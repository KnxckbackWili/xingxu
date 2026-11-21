export class ApiError extends Error {
  status: number;
  detail: any;
  constructor(status: number, detail: any) {
    super(
      typeof detail === "string"
        ? detail
        : Array.isArray(detail)
          ? detail.map((d) => d.msg || String(d)).join("；")
          : detail?.message || "操作未完成，请重试",
    );
    this.status = status;
    this.detail = detail;
  }
}
let refreshing: Promise<boolean> | null = null;
export async function api<T = any>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData))
    headers.set("Content-Type", "application/json");
  const csrf = document.cookie
    .split("; ")
    .find((x) => x.startsWith("agvpm_csrf="))
    ?.split("=")
    .slice(1)
    .join("=");
  if (csrf) headers.set("X-CSRF-Token", decodeURIComponent(csrf));
  let response = await fetch(`/api${path}`, {
    ...options,
    headers,
    credentials: "same-origin",
  });
  if (response.status === 401 && !path.startsWith("/auth/")) {
    if (!refreshing)
      refreshing = fetch("/api/auth/refresh", {
        method: "POST",
        credentials: "same-origin",
        headers,
      })
        .then((r) => r.ok)
        .finally(() => {
          refreshing = null;
        });
    if (await refreshing) {
      const renewedCsrf = document.cookie
        .split("; ")
        .find((x) => x.startsWith("agvpm_csrf="))
        ?.split("=")
        .slice(1)
        .join("=");
      if (renewedCsrf)
        headers.set("X-CSRF-Token", decodeURIComponent(renewedCsrf));
      response = await fetch(`/api${path}`, {
        ...options,
        headers,
        credentials: "same-origin",
      });
    } else window.dispatchEvent(new Event("session-expired"));
  }
  if (response.status === 304) return undefined as T;
  if (!response.ok) {
    const body = await response
      .json()
      .catch(() => ({ detail: response.statusText }));
    throw new ApiError(response.status, body.detail || body);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}
export const post = (path: string, body?: any) =>
  api(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });
export const patch = (path: string, body: any) =>
  api(path, { method: "PATCH", body: JSON.stringify(body) });
export const put = (path: string, body: any) =>
  api(path, { method: "PUT", body: JSON.stringify(body) });
export const remove = (path: string) => api(path, { method: "DELETE" });
export const filePreviewHref = (source: "files" | "template-assets", id: string) =>
  `/preview/${source}/${encodeURIComponent(id)}`;
export const download = (path: string) => {
  if (new URL(path, window.location.origin).searchParams.get("preview") === "1") {
    window.open(`/api${path}`, "_blank", "noopener");
    return;
  }
  const link = document.createElement("a");
  link.href = `/api${path}`;
  link.download = "";
  document.body.appendChild(link);
  link.click();
  link.remove();
};
