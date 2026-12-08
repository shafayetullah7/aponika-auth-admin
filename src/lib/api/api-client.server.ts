import { appendResponseHeader, type HTTPEvent } from "vinxi/http";

type SsrRequestEvent = {
  nativeEvent: HTTPEvent & {
    node: { res: { headersSent: boolean; writableEnded: boolean } };
  };
};

/** Server-only cookie forwarding. Never included in the browser bundle. */
export function propagateSetCookies(event: unknown, response: Response): void {
  const { nativeEvent } = event as SsrRequestEvent;
  if (nativeEvent.node.res.headersSent || nativeEvent.node.res.writableEnded) return;
  const cookies = response.headers.getSetCookie();
  for (const cookie of cookies) {
    appendResponseHeader(nativeEvent, "Set-Cookie", cookie);
  }
}
