import { config } from "~/lib/config";
import { ApiError } from "./types";
import { createRefreshCoordinator, classifyRefresh, refreshAcrossTabs } from "./refresh-coordinator";

export interface FetchOptions extends RequestInit {
  params?: Record<string, string | number | boolean | undefined>;
  strict?: boolean;
  redirectOnUnauthorized?: boolean;
  unwrapData?: boolean;
}

function getCookieFromStr(cookieStr: string, name: string): string | undefined {
  if (!cookieStr) return undefined;
  const regex = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`);
  const match = cookieStr.match(regex);
  return match ? match[1] : undefined;
}

function getUniversalCookie(name: string, headers?: Headers): string | undefined {
  if (typeof window !== "undefined") {
    return getCookieFromStr(document.cookie, name);
  }

  if (headers) {
    const cookieHeader = headers.get("cookie");
    if (cookieHeader) {
      return getCookieFromStr(cookieHeader, name);
    }
  }

  return undefined;
}

function getRequestTimeout(): number {
  return import.meta.env.SSR
    ? config.api.timeout.server
    : config.api.timeout.client;
}

function createTimeoutSignal(userSignal?: AbortSignal | null): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(getRequestTimeout());

  if (!userSignal) {
    return timeoutSignal;
  }

  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([userSignal, timeoutSignal]);
  }

  return userSignal;
}

export const buildURL = (
  endpoint: string,
  params?: Record<string, string | number | boolean | undefined>,
): string => {
  const baseURL = config.api.baseUrl;
  const base = baseURL.endsWith("/") ? baseURL : `${baseURL}/`;
  const path = endpoint.startsWith("/") ? endpoint.slice(1) : endpoint;
  const url = new URL(path, base);

  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        url.searchParams.append(key, String(value));
      }
    });
  }

  return url.toString();
};

const refreshCoordinator = createRefreshCoordinator<Response>();

function getSetCookiesFromResponse(response: Response): string[] {
  const headersAny = response.headers as unknown as {
    getSetCookie?: () => string[];
  };

  if (typeof headersAny.getSetCookie === "function") {
    const cookies = headersAny.getSetCookie();
    if (cookies.length > 0) {
      return cookies;
    }
  }

  const raw = response.headers.get("set-cookie");
  return raw ? [raw] : [];
}

function parseSetCookiePair(
  setCookie: string,
): { name: string; value: string } | null {
  const part = setCookie.split(";")[0]?.trim();
  if (!part) return null;

  const eq = part.indexOf("=");
  if (eq <= 0) return null;

  return {
    name: part.slice(0, eq),
    value: part.slice(eq + 1),
  };
}

function mergeCookieHeader(
  existingCookieHeader: string | null,
  setCookies: string[],
): string {
  const jar = new Map<string, string>();

  if (existingCookieHeader) {
    for (const segment of existingCookieHeader.split(/;\s*/)) {
      const eq = segment.indexOf("=");
      if (eq > 0) {
        jar.set(segment.slice(0, eq), segment.slice(eq + 1));
      }
    }
  }

  for (const setCookie of setCookies) {
    const parsed = parseSetCookiePair(setCookie);
    if (parsed) {
      jar.set(parsed.name, parsed.value);
    }
  }

  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}


export async function fetcher<T>(
  endpoint: string,
  options: FetchOptions = {},
): Promise<T> {
  const {
    params,
    strict = true,
    redirectOnUnauthorized = true,
    unwrapData = true,
    signal,
    ...fetchOptions
  } = options;
  const url = buildURL(endpoint, params);

  const headers = new Headers(fetchOptions.headers || {});
  if (!headers.has("Content-Type") && !(fetchOptions.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let event: any;
  if (import.meta.env.SSR) {
    try {
      const { getRequestEvent } = await import("solid-js/web");
      event = getRequestEvent();
      if (event && !headers.has("cookie")) {
        const cookie = event.request.headers.get("cookie");
        if (cookie) {
          headers.set("cookie", cookie);
        }
      }
    } catch {
      // Outside request context.
    }
  }

  const method = fetchOptions.method?.toUpperCase() || "GET";
  const stateChangingMethods = ["POST", "PUT", "DELETE", "PATCH"];
  if (stateChangingMethods.includes(method)) {
    const xsrfToken = getUniversalCookie("xsrf-token", headers);
    if (xsrfToken) {
      headers.set("X-XSRF-TOKEN", xsrfToken);
    }
  }

  const makeRequest = (opts: RequestInit, requestHeaders: Headers) =>
    fetch(url, {
      ...opts,
      headers: requestHeaders,
      credentials: "include",
      signal: createTimeoutSignal(signal),
    });

  try {
    let response = await makeRequest(fetchOptions, headers);

    const isAuthRoute =
      endpoint.startsWith("/admin/auth/login") ||
      endpoint.startsWith("/admin/auth/refresh") ||
      endpoint.startsWith("/admin/auth/register");

    if (response.status === 401 && strict && !isAuthRoute) {
      const refreshHeaders = new Headers();
      const cookieHeader = headers.get("cookie");
      if (cookieHeader) refreshHeaders.set("cookie", cookieHeader);
      const refresh = () => {
        const xsrf = getUniversalCookie("xsrf-token", refreshHeaders);
        if (xsrf) refreshHeaders.set("X-XSRF-TOKEN", xsrf);
        return fetch(buildURL("/admin/auth/refresh"), {
          method: "POST",
          credentials: "include",
          headers: refreshHeaders,
          cache: "no-store",
          signal: AbortSignal.timeout(getRequestTimeout()),
        });
      };

      let refreshed: Response;
      try {
        refreshed = await refreshCoordinator.run(
          import.meta.env.SSR,
          event?.request,
          cookieHeader ?? "",
          () => {
            if (import.meta.env.SSR || typeof navigator === "undefined" || !navigator.locks) return refresh();
            return refreshAcrossTabs(
              (operation) => navigator.locks.request("aponika-admin-refresh", { signal: AbortSignal.timeout(getRequestTimeout()) }, operation),
              () => fetch(buildURL("/admin/auth/check"), {
                credentials: "include",
                cache: "no-store",
                signal: AbortSignal.timeout(getRequestTimeout()),
              }),
              refresh,
              (result) => result.status,
            );
          },
        );
      } catch {
        throw new ApiError("Session verification temporarily unavailable", 503);
      }

      const outcome = classifyRefresh(refreshed.status);
      if (outcome === "unavailable") {
        throw new ApiError("Session verification temporarily unavailable", 503);
      }

      if (outcome === "retry") {
        if (import.meta.env.SSR && event) {
          const { propagateSetCookies } = await import("./api-client.server");
          propagateSetCookies(event, refreshed);
        }
        const retryHeaders = new Headers(headers);
        const refreshedCookies = getSetCookiesFromResponse(refreshed);
        if (import.meta.env.SSR && refreshedCookies.length > 0) {
          retryHeaders.set("cookie", mergeCookieHeader(cookieHeader, refreshedCookies));
        }
        const newXsrf = getUniversalCookie("xsrf-token", retryHeaders);
        if (newXsrf && stateChangingMethods.includes(method)) {
          retryHeaders.set("X-XSRF-TOKEN", newXsrf);
        }
        response = await makeRequest(fetchOptions, retryHeaders);
      }

      if (response.status === 401 && redirectOnUnauthorized) {
        if (import.meta.env.SSR) {
          const { redirect } = await import("@solidjs/router");
          throw redirect("/login");
        }
        if (typeof window !== "undefined") window.location.href = "/login";
      }
    }

    if (import.meta.env.SSR && event) {
      const { propagateSetCookies } = await import("./api-client.server");
      propagateSetCookies(event, response);
    }

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const message =
        errorData &&
        typeof errorData === "object" &&
        "message" in errorData &&
        typeof errorData.message === "string"
          ? errorData.message
          : `API Error: ${response.status}`;
      throw new ApiError(message, response.status, errorData);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const result = await response.json().catch(() => ({}));

    if (!unwrapData) {
      return result as T;
    }

    if (
      result &&
      typeof result === "object" &&
      "success" in result &&
      "data" in result
    ) {
      return result.data as T;
    }

    return result as T;
  } catch (error) {
    if (error instanceof Response || error instanceof ApiError) {
      throw error;
    }

    throw new ApiError(
      error instanceof Error ? error.message : "Network request failed",
      0,
    );
  }
}

export const api = fetcher;

export async function fetchAbsolute<T>(
  absoluteUrl: string,
  options: FetchOptions = {},
): Promise<T> {
  const { params: _params, strict: _strict, unwrapData: _unwrap, signal, ...init } =
    options;
  const headers = new Headers(init.headers);

  try {
    const response = await fetch(absoluteUrl, {
      ...init,
      headers,
      signal: createTimeoutSignal(signal),
    });

    if (!response.ok) {
      throw new ApiError(response.statusText || "Request failed", response.status);
    }

    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    throw new ApiError(
      error instanceof Error ? error.message : "Network request failed",
      0,
    );
  }
}
