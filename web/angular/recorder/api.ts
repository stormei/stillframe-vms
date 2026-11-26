import { Injectable } from "@angular/core";

export class RecorderError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

@Injectable({ providedIn: "root" })
export class RecorderApi {
  authenticated = false;
  async request<T>(
    path: string,
    data?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const response = await fetch(
      "/api/" + path,
      data === undefined
        ? { cache: "no-store", signal }
        : {
            method: "POST",
            signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          },
    );
    if (!response.ok) {
      if (response.status === 401 && this.authenticated) location.reload();
      const body = await response.json().catch(() => null);
      throw new RecorderError(
        response.status,
        typeof body?.error === "string" ? body.error : "Request failed.",
      );
    }
    return response.json();
  }
}
