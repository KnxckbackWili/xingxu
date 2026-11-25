import { createContext, lazy, Suspense, useContext, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import {
  createBrowserRouter,
  RouterProvider,
  NavLink,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import {
  Alert,
  Button,
  ConfigProvider,
  Dropdown,
  Drawer,
  Form,
  Input,
  Modal,
  theme as antdTheme,
  message,
  type ThemeConfig,
} from "antd";
import zhCN from "antd/locale/zh_CN";
import {
  HomeOutlined,
  AppstoreOutlined,
  CarOutlined,
  HistoryOutlined,
  SettingOutlined,
  LogoutOutlined,
  LockOutlined,
  MoonOutlined,
  SunOutlined,
  MenuOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  DownOutlined,
  WindowsOutlined,
} from "@ant-design/icons";
import { api, post, put } from "./api/client";
import { productName } from "./brand";
import type { User } from "./api/types";
import Person from "./components/Person";
import Home from "./pages/Home";
import ProjectPage from "./pages/Project";
import { Templates, TemplateEditor, VehicleTypes } from "./pages/Templates";
import History from "./pages/History";
import Settings from "./pages/Settings";
import { Loading } from "./components/Shared";
const loginTheme: ThemeConfig = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    colorText: "var(--agv-login-text)",
    colorTextPlaceholder: "var(--agv-login-muted)",
    controlHeightLG: 48,
  },
  components: {
    Form: { labelColor: "var(--agv-login-text)" },
    Input: {
      colorBgContainer: "var(--agv-login-field)",
      colorBorder: "var(--agv-login-border)",
      hoverBorderColor: "var(--agv-login-muted)",
      activeBorderColor: "var(--agv-login-text)",
      activeShadow: "0 0 0 1px var(--agv-login-text)",
    },
    Button: {
      colorPrimary: "var(--agv-login-text)",
      colorPrimaryHover: "var(--agv-login-action-hover)",
      colorPrimaryActive: "var(--agv-login-action-hover)",
      primaryColor: "var(--agv-login-bg)",
    },
  },
};
type SessionView = {
  user?: User; checking: boolean; dark: boolean;
  setDark: Dispatch<SetStateAction<boolean>>;
  setUser: Dispatch<SetStateAction<User | undefined>>;
};
const SessionContext = createContext<SessionView | undefined>(undefined);
const FilePreview = lazy(() => import("./pages/FilePreview"));
function SessionRoutes({ preview = false }: { preview?: boolean }) {
  const session = useContext(SessionContext)!;
  if (session.checking) return <Loading />;
  if (!session.user) return <ConfigProvider theme={loginTheme}><Login onLogin={session.setUser} /></ConfigProvider>;
  if (preview) return <Suspense fallback={<Loading />}><FilePreview /></Suspense>;
  return <Shell
    user={session.user} dark={session.dark} setDark={session.setDark}
    onLogout={() => session.setUser(undefined)}
  />;
}
// A data router lets editors block in-app Back/Forward as well as link navigation.
const appRouter = createBrowserRouter([
  { path: "/preview/:source/:id", element: <SessionRoutes preview /> },
  { path: "*", element: <SessionRoutes /> },
]);
export default function App() {
  const [user, setUser] = useState<User>(),
    [checking, setChecking] = useState(true),
    [dark, setDark] = useState(localStorage.getItem("xingxu-theme") === "dark");
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    localStorage.setItem("xingxu-theme", dark ? "dark" : "light");
  }, [dark]);
  useEffect(() => {
    void api("/auth/me")
      .then(setUser)
      .catch(() => {})
      .finally(() => setChecking(false));
    const expired = () => {
      setUser(undefined);
      message.warning("登录已失效，请重新登录");
    };
    window.addEventListener("session-expired", expired);
    return () => window.removeEventListener("session-expired", expired);
  }, []);
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        components: { Button: { primaryColor: "var(--agv-on-primary)" } },
        token: {
          colorTextPlaceholder: "var(--agv-text-secondary)",
          colorPrimary: dark ? "#8fb4ff" : "#2563eb",
          borderRadius: 10,
          fontFamily:
            'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
          controlHeight: 38,
        },
      }}
    >
      <SessionContext.Provider value={{ user, checking, dark, setDark, setUser }}>
        <RouterProvider router={appRouter} />
      </SessionContext.Provider>
    </ConfigProvider>
  );
}
function WindowsDownloads() {
  return (
    <div className="windows-downloads" role="group" aria-label="Windows 客户端下载">
      <span className="windows-downloads-title"><WindowsOutlined aria-hidden />Windows 客户端</span>
      <div className="windows-downloads-links">
        <a href="/downloads/windows/setup.exe" download aria-label="下载 Windows 64 位安装版">下载安装版</a>
        <a href="/downloads/windows/portable.zip" download aria-label="下载 Windows 64 位免安装版">免安装版</a>
      </div>
    </div>
  );
}

function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!themeColor) return;
    const previous = themeColor.content;
    themeColor.content = getComputedStyle(document.documentElement).getPropertyValue("--agv-login-bg").trim();
    return () => { themeColor.content = previous; };
  }, []);
  return (
    <main className="login-page">
      <div className="login-intro">
        <img className="login-logo" src="/brand/hcgz-white.svg" alt="HCGZ 杭叉国自智能" />
      </div>
      <section className="login-panel" aria-labelledby="login-title">
        <div className="login-form">
          <h1 id="login-title">{productName}</h1>
          <p className="login-description">使用团队账号登录</p>
          <Form
            layout="vertical"
            requiredMark={false}
            onFinish={async (values) => {
              setBusy(true);
              setError("");
              try {
                const r = await post("/auth/login", values);
                onLogin(r.user || r);
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Form.Item
              name="username"
              label="用户名"
              rules={[{ required: true, message: "请输入用户名" }]}
            >
              <Input
                autoFocus={window.matchMedia("(pointer: fine)").matches}
                autoComplete="username"
                placeholder="输入用户名"
                size="large"
              />
            </Form.Item>
            <Form.Item
              name="password"
              label="密码"
              rules={[{ required: true, message: "请输入密码" }]}
            >
              <Input.Password
                autoComplete="current-password"
                iconRender={visible => (
                  <button type="button" aria-label={visible ? "隐藏密码" : "显示密码"}>
                    {visible ? <EyeOutlined aria-hidden /> : <EyeInvisibleOutlined aria-hidden />}
                  </button>
                )}
                placeholder="输入密码"
                size="large"
              />
            </Form.Item>
            {error && <Alert type="error" showIcon message={error} />}
            <Button
              type="primary"
              htmlType="submit"
              block
              size="large"
              loading={busy}
            >
              登录 <ArrowRightOutlined />
            </Button>
          </Form>
          <p className="login-help">需要账号或忘记密码？请联系系统管理员。</p>
          <WindowsDownloads />
        </div>
      </section>
    </main>
  );
}
function Shell({
  user,
  dark,
  setDark,
  onLogout,
}: {
  user: User;
  dark: boolean;
  setDark: (v: boolean) => void;
  onLogout: () => void;
}) {
  const [menu, setMenu] = useState(false),
    [online, setOnline] = useState(navigator.onLine),
    [passwordOpen, setPasswordOpen] = useState(false);
  const [form] = Form.useForm();
  const location = useLocation();
  const inProject = location.pathname.startsWith("/projects/");
  useEffect(() => setMenu(false), [location.pathname]);
  useEffect(() => {
    if (!menu) return;
    const desktop = window.matchMedia("(min-width: 701px)");
    const closeOnDesktop = () => { if (desktop.matches) setMenu(false); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [menu]);
  useEffect(() => {
    const check = () => setOnline(navigator.onLine);
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    return () => {
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
    };
  }, []);
  const logout = async () => {
    await post("/auth/logout");
    onLogout();
  };
  const nav = [
    { path: "/", title: "项目总览", icon: <HomeOutlined /> },
    { path: "/templates", title: "模板", icon: <AppstoreOutlined /> },
    { path: "/vehicle-types", title: "车型库", icon: <CarOutlined /> },
    { path: "/history", title: "操作记录", icon: <HistoryOutlined /> },
    ...(user.role === "admin"
      ? [{ path: "/settings", title: "设置", icon: <SettingOutlined /> }]
      : []),
  ];
  const brand = (
    <NavLink to="/" className="brand" onClick={() => setMenu(false)}>
      <img className="brand-symbol" src="/xingxu-icon-192.png" alt="" width={26} height={26} />
      <strong>{productName}</strong>
    </NavLink>
  );
  const navigation = (
    <nav className="workspace-nav" aria-label="主导航">
      {nav.map((n) => (
        <NavLink
          key={n.path}
          to={n.path}
          end={n.path === "/"}
          onClick={() => setMenu(false)}
          className={({ isActive }) =>
            isActive || (n.path === "/" && inProject) ? "nav-item active" : "nav-item"
          }
        >
          {n.icon}
          <span>{n.title}</span>
        </NavLink>
      ))}
      <WindowsDownloads />
    </nav>
  );
  return (
    <div className="app-shell">
      <aside className="sidebar">
        {brand}
        {navigation}
      </aside>
      <Drawer title={brand} placement="left" width={256} open={menu}
        onClose={() => setMenu(false)} rootClassName="workspace-drawer" aria-label="工作空间导航">
        {navigation}
      </Drawer>
      <div className="main-shell">
        <header className="app-header">
          <div className="header-left">
            <Button
              className="mobile-menu-button"
              type="text"
              icon={<MenuOutlined />}
              aria-expanded={menu}
              aria-haspopup="dialog"
              onClick={() => setMenu(true)}
              aria-label="导航菜单"
            />
            {inProject ? (
              <Link to="/" className="project-home-link" aria-label="返回项目总览">
                <ArrowLeftOutlined aria-hidden="true" /> 项目总览
              </Link>
            ) : (
              <span className="header-product">
                <b className="header-brand">{productName}</b><span>/</span>{" "}
                {nav.find((n) => n.path === "/" ? location.pathname === "/" : location.pathname.startsWith(n.path))?.title}
              </span>
            )}
          </div>
          <div className="header-right">
            <span className="connection-status">
              <span className={online ? "sync-dot" : "offline-dot"} />
              {online ? "已连接" : "网络断开"}
            </span>
            <Button
              type="text"
              aria-label={dark ? "切换浅色" : "切换深色"}
              icon={dark ? <SunOutlined /> : <MoonOutlined />}
              onClick={() => setDark(!dark)}
            />
            <Dropdown
              trigger={["click"]}
              menu={{
                items: [
                  {
                    key: "password",
                    icon: <LockOutlined />,
                    label: "修改我的密码",
                  },
                  {
                    key: "logout",
                    icon: <LogoutOutlined />,
                    label: "退出登录",
                  },
                ],
                onClick: ({ key }) =>
                  key === "password"
                    ? setPasswordOpen(true)
                    : void logout().catch((e) => message.error(e.message)),
              }}
            >
              <button type="button" className="account-menu" aria-label={`${user.display_name}的账号菜单`} aria-haspopup="menu">
                <Person name={user.display_name} />
                <span className="role-label">
                  {user.role === "admin" ? "管理员" : "员工"}
                </span>
                <DownOutlined aria-hidden />
              </button>
            </Dropdown>
          </div>
        </header>
        {!online && (
          <Alert
            className="offline-alert"
            banner
            type="warning"
            message="没有网络，暂时不能保存。已填内容会保留，恢复网络后请点重试保存。"
          />
        )}
        <main className="main-content">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route
              path="/projects/:id/:tab?"
              element={<ProjectPage user={user} />}
            />
            <Route path="/templates" element={<Templates />} />
            <Route path="/templates/:id" element={<TemplateEditor />} />
            <Route path="/vehicle-types" element={<VehicleTypes />} />
            <Route path="/history" element={<History />} />
            <Route
              path="/settings"
              element={
                user.role === "admin" ? (
                  <Settings />
                ) : (
                  <Navigate to="/" replace />
                )
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
      <Modal
        title="修改我的密码"
        open={passwordOpen}
        onCancel={() => setPasswordOpen(false)}
        okText="修改密码"
        onOk={async () => {
          try {
            const v = await form.validateFields();
            await put("/auth/password", v);
            setPasswordOpen(false);
            form.resetFields();
            onLogout();
            message.success("密码已修改，请重新登录");
          } catch (e) {
            if (e instanceof Error) message.error(e.message);
          }
        }}
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="old_password"
            label="当前密码"
            rules={[{ required: true }]}
          >
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Form.Item
            name="new_password"
            label="新密码"
            rules={[{ required: true }, { min: 8, message: "至少 8 个字符" }]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
