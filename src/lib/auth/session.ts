import { action, createAsync, query, redirect } from "@solidjs/router";
import { ApiError } from "~/lib/api/types";
import { adminAuthApi } from "~/lib/api/admin-auth.api";

export const getSession = query(async () => {
  "use server";
  try {
    return await adminAuthApi.checkAuth();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}, "admin-session");

export const logoutAction = action(async () => {
  "use server";
  try {
    await adminAuthApi.logout();
  } catch (error: unknown) {
    // Do not signal a successful logout when the backend could not revoke it.
    if (!(error instanceof ApiError && error.status === 401)) throw error;
  }

  throw redirect("/login", {
    revalidate: "admin-session",
  });
}, "admin-logout");

export const useSession = () => createAsync(() => getSession());
