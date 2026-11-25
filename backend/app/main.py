"""Application and same-origin web entrypoint."""
from contextlib import asynccontextmanager
from importlib import import_module
from pathlib import Path
import hmac
from fastapi import FastAPI,Request,HTTPException
from fastapi.responses import JSONResponse,FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from app import config
from app.db import init_db,engine
from app.deps import validate_route_permissions
from app.middleware import TrustedHostsMiddleware,StaticAssetCompressionMiddleware,HTTPSOnlyMiddleware,UploadBodyLimitMiddleware

@asynccontextmanager
async def lifespan(app):
    config.validate_public_mode();validate_route_permissions(app);init_db()
    yield
app=FastAPI(title=config.APP_NAME,version=config.APP_VERSION,lifespan=lifespan)
if config.CORS_ORIGINS:
    from fastapi.middleware.cors import CORSMiddleware
    app.add_middleware(CORSMiddleware,allow_origins=config.CORS_ORIGINS,allow_credentials=True,allow_methods=['*'],allow_headers=['*'])
app.add_middleware(StaticAssetCompressionMiddleware)
app.add_middleware(UploadBodyLimitMiddleware)
if config.FORCE_HTTPS:app.add_middleware(HTTPSOnlyMiddleware)
if config.TRUSTED_HOSTS!=['*']:app.add_middleware(TrustedHostsMiddleware,allowed_hosts=config.TRUSTED_HOSTS)
@app.middleware('http')
async def security(request:Request,call_next):
    if request.url.path.startswith('/api') and not request.url.path.startswith('/api/system/updates'):
        from app.services.system_updates import is_maintenance
        if is_maintenance():return JSONResponse({'detail':'软件正在更新，暂时不能操作，请稍后刷新'},status_code=503)
    if request.method in {'POST','PUT','PATCH','DELETE'} and request.url.path.startswith('/api'):
        origin=request.headers.get('origin')
        if origin and origin.rstrip('/')!=str(request.base_url).rstrip('/') and origin not in config.CORS_ORIGINS:
            return JSONResponse({'detail':'跨站请求被拒绝'},status_code=403)
        bearer=request.headers.get('authorization','').lower().startswith('bearer ')
        needs_csrf=bool(request.cookies.get(config.COOKIE_ACCESS_NAME) or request.cookies.get(config.COOKIE_REFRESH_NAME))
        if request.url.path!='/api/auth/login' and not bearer and needs_csrf:
            csrf=request.cookies.get(config.COOKIE_CSRF_NAME,'');header=request.headers.get('x-csrf-token','')
            if not csrf or not hmac.compare_digest(csrf,header):return JSONResponse({'detail':'CSRF 校验失败，请刷新页面'},status_code=403)
    response=await call_next(request)
    response.headers['X-Content-Type-Options']='nosniff';response.headers.setdefault('X-Frame-Options','DENY')
    if config.FORCE_HTTPS:response.headers['Strict-Transport-Security']='max-age=31536000; includeSubDomains'
    response.headers['Referrer-Policy']='same-origin';response.headers['Permissions-Policy']='camera=(self), microphone=(), geolocation=()'
    if request.url.path.startswith('/api'):response.headers.setdefault('Cache-Control','private, no-cache')
    return response

# Routers use the complete /api prefix, including the retained system services.
for name in ('auth','users','system','system_updates','trash','excel','templates','template_assets','files','inventory','site_visits','business'):
    module=import_module('app.routers.'+name)
    app.include_router(module.router)
@app.get('/health')
def health():
    with engine.connect() as conn:conn.execute(text('SELECT 1'))
    return {'status':'ok','version':config.APP_VERSION}

web=Path('/app/frontend/dist')
if not (web/'index.html').is_file():web=Path(__file__).resolve().parents[2]/'frontend/dist'
windows_downloads = {
    'setup.exe': (f'{config.APP_NAME}-Windows-x64-安装程序.exe', 'application/octet-stream'),
    'portable.zip': (f'{config.APP_NAME}-Windows-x64.zip', 'application/zip'),
}

@app.api_route('/downloads/windows/{package:path}', methods=['GET', 'HEAD'], include_in_schema=False)
def download_windows_client(package: str):
    release = windows_downloads.get(package)
    if release is None:
        raise HTTPException(404, '客户端安装包不存在')
    path = web / 'downloads' / 'windows' / package
    if not path.is_file():
        raise HTTPException(404, '客户端安装包不存在')
    filename, media_type = release
    return FileResponse(path, media_type=media_type, filename=filename, headers={'Cache-Control': 'public, no-cache'})

if web.is_dir():
    if (web/'assets').is_dir():app.mount('/assets',StaticFiles(directory=web/'assets'),name='assets')
    @app.get('/{path:path}',include_in_schema=False)
    def spa(path:str):
        if path.startswith(('api/','health/','downloads/')):raise HTTPException(404,'接口不存在')
        target=(web/path).resolve()
        if target.is_relative_to(web.resolve()) and target.is_file():return FileResponse(target)
        return FileResponse(web/'index.html',headers={'Cache-Control':'no-store'})
