import { type ApiClient, createApiClient } from "@repo/api-client";

export type { ApiClient };

// An answer from the API that isn't a success. `code` is the stable error code, such as
// UNAUTHORIZED; `message` is the sentence the API wrote for people.
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function isApiError(error: unknown, code: string): error is ApiError {
  return error instanceof ApiError && error.code === code;
}

// A connection can hang without failing. After this long, the screen says so instead of waiting.
const TIMEOUT_MS = 20_000;

type Send = (request: Request, init?: RequestInit) => Promise<Response>;

const withTimeLimit =
  (send: Send): Send =>
  async (request) => {
    const limit = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error("The API didn't answer in time.");
        limit.abort(error);
        reject(error);
      }, TIMEOUT_MS);
    });
    try {
      return await Promise.race([send(request, { signal: limit.signal }), tooLate]);
    } finally {
      clearTimeout(timer);
    }
  };

// Every request carries the person's access token when they're signed in.
export function createWebApi(
  baseUrl: string,
  getAccessToken: () => Promise<string | null>,
  fetchImpl: Send = (request, init) => fetch(request, init),
): ApiClient {
  // Asking for the token is inside the time limit too: signing in is another service.
  const send: Send = async (request, init) => {
    const token = await getAccessToken();
    if (token) {
      request.headers.set("Authorization", `Bearer ${token}`);
    }
    return fetchImpl(request, init);
  };
  return createApiClient(baseUrl, { fetch: withTimeLimit(send) });
}

type Result<T> = { data?: T; error?: unknown; response: Response };

// The data of a successful answer, or an ApiError built from the shared error shape.
export function unwrap<T>({ data, error, response }: Result<T>): T {
  if (response.ok && data !== undefined) {
    return data;
  }
  const body = (error as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
  throw new ApiError(
    response.status,
    typeof body?.code === "string" ? body.code : "UNKNOWN",
    typeof body?.message === "string" ? body.message : "Something went wrong. Try again.",
  );
}
