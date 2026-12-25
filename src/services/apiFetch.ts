import { auth } from './firebase';

/**
 * Authenticated fetch wrapper for MedGuard AI backend API routes.
 * Attaches the current Firebase ID token as a Bearer header so the server
 * can verify the caller without legacy SQLite session cookies.
 * Automatically refreshes the token once on a 401 response.
 */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const buildHeaders = async (forceRefresh: boolean): Promise<Headers> => {
    const headers = new Headers(init.headers);
    const user = auth.currentUser;
    if (user && !headers.has('Authorization')) {
      try {
        const token = await user.getIdToken(forceRefresh);
        if (token) {
          headers.set('Authorization', `Bearer ${token}`);
        }
      } catch {
        // Proceed without token so the server returns a clean 401 JSON response
      }
    }
    return headers;
  };

  const firstHeaders = await buildHeaders(false);
  const response = await fetch(input, {
    ...init,
    headers: firstHeaders,
  });

  if (response.status === 401 && auth.currentUser) {
    const retryHeaders = await buildHeaders(true);
    return fetch(input, {
      ...init,
      headers: retryHeaders,
    });
  }

  return response;
}
