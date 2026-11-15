import { createContext, useContext, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import {
  createBrowserRouter,
  RouterProvider,
  NavLink,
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
  Form,
  Input,
  Modal,
  theme as antdTheme,
  message,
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
  CloseOutlined,
  ArrowRightOutlined,
} from "@ant-design/icons";
import { api, post, put } from "./api/client";
import type { User } from "./api/types";
import Person from "./components/Person";
import Home from "./pages/Home";
import ProjectPage from "./pages/Project";
import { Templates, TemplateEditor, VehicleTypes } from "./pages/Templates";
import History from "./pages/History";
import Settings from "./pages/Settings";
import { Loading } from "./components/Shared";
type SessionView = {
  user?: User; checking: boolean; dark: boolean;
  setDark: Dispatch<SetStateAction<boolean>>;
  setUser: Dispatch<SetStateAction<User | undefined>>;
};
const SessionContext = createContext<SessionView | undefined>(undefined);
function SessionRoutes() {
  const session = useContext(SessionContext)!;
  return session.checking ? <Loading /> : session.user ? <Shell
    user={session.user} dark={session.dark} setDark={session.setDark}
    onLogout={() => session.setUser(undefined)}
  /> : <Login onLogin={session.setUser} />;
}
// A data router lets editors block in-app Back/Forward as well as link navigation.
const appRouter = createBrowserRouter([{ path: "*", element: <SessionRoutes /> }]);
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
        token: {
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
function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <div className="login-page">
      <section className="login-intro">
        <div className="brand">
          <span className="brand-symbol">序</span>
          <strong>
            行序<span>XINGXU</span>
          </strong>
        </div>
        <div>
          <p className="eyebrow">为现场协作而生</p>
          <h1>
            把项目记清楚，
            <br />
            让工作有条理。
          </h1>
          <p>
            车辆、工作、问题、资料和物品。
            <br />
            需要关心的事情，一起记录，一眼看清。
          </p>
          <div className="login-checklist">
            {[
              "每一台车，都有进度",
              "每一项工作，都有记录",
              "每一次修改，都有来源",
            ].map((s) => (
              <span key={s}>
                <span className="tiny-check">✓</span>
                {s}
              </span>
            ))}
          </div>
        </div>
        <small>行序 4.0 · 项目工作台</small>
      </section>
      <section className="login-panel">
        <div className="login-form">
          <span className="eyebrow">欢迎回来</span>
          <h2>登录行序</h2>
          <p className="muted">使用你的团队账号，继续今天的工作。</p>
          <Form
            layout="vertical"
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
                autoFocus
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
        </div>
      </section>
    </div>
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
  useEffect(() => setMenu(false), [location.pathname]);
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
  return (
    <div className="app-shell">
      {menu && (
        <button
          className="menu-backdrop"
          aria-label="关闭菜单"
          onClick={() => setMenu(false)}
        />
      )}
      <aside className={`sidebar ${menu ? "mobile-open" : ""}`}>
        <NavLink to="/" className="brand">
          <span className="brand-symbol">序</span>
          <strong>
            行序<span>项目工作台</span>
          </strong>
        </NavLink>
        <div className="nav-caption">工作空间</div>
        <nav aria-label="主导航">
          {nav.map((n) => (
            <NavLink
              key={n.path}
              to={n.path}
              end={n.path === "/"}
              className={({ isActive }) =>
                isActive || (n.path === "/" && location.pathname.startsWith("/projects/"))
                  ? "nav-item active" : "nav-item"
              }
            >
              {n.icon}
              <span>{n.title}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className="status-dot" />
          让项目，有序向前。<small>VERSION 4.0</small>
        </div>
      </aside>
      <div className="main-shell">
        <header className="app-header">
          <div className="header-left">
            <Button
              className="mobile-menu-button"
              type="text"
              icon={menu ? <CloseOutlined /> : <MenuOutlined />}
              onClick={() => setMenu(!menu)}
              aria-label="导航菜单"
            />
            <span className="header-product">
              <b className="header-brand">行序</b><span>/</span>{" "}
              {nav.find((n) =>
                n.path === "/"
                  ? location.pathname === "/"
                  : location.pathname.startsWith(n.path),
              )?.title || "项目工作区"}
            </span>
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
              <button className="account-menu">
                <Person name={user.display_name} />
                <span className="role-label">
                  {user.role === "admin" ? "管理员" : "员工"}
                </span>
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
