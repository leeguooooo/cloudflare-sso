type RefreshPayload = { access_token?: string }

/** The stored token last checked against the cookie; anything else in localStorage gets re-minted. */
let syncedToken: string | null = null

/** aud of a stored JWT ('' if unreadable); only used to skip a needless refresh, never trusted. */
const audienceOf = (token: string) => {
  try {
    const part = token.split('.')[1] || ''
    const claims = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')))
    return typeof claims?.aud === 'string' ? claims.aud : ''
  } catch {
    return ''
  }
}

/**
 * /account and /admin act for the account behind the session cookie. The token kept in
 * localStorage may have been issued to an app (signing in through an app's login page stores
 * that app's token), which the account center refuses, so it is replaced by one from the cookie
 * (/api/auth/refresh always answers a cookie refresh with an account-center token).
 */
export default defineNuxtRouteMiddleware(async (to) => {
  const protectedPath = to.path === '/account' || to.path.startsWith('/admin')
  if (!protectedPath || !process.client) return

  // On the first protected page of a load, and whenever something (a sign-in through an app's
  // login page) stored a different token since.
  const config = useRuntimeConfig()
  const stored = localStorage.getItem('sso_access_token') || ''
  const alreadyAccountCenter = Boolean(stored && config.public.defaultClientId && audienceOf(stored) === config.public.defaultClientId)
  if (!alreadyAccountCenter && (syncedToken === null || stored !== syncedToken)) {
    try {
      const data = await $fetch<RefreshPayload>(`${config.public.apiBase}/auth/refresh`, { method: 'POST', body: {} })
      if (data?.access_token) localStorage.setItem('sso_access_token', data.access_token)
    } catch (err: any) {
      // Signed out or session revoked: a stored token would only fail later.
      const status = Number(err?.status || err?.statusCode || err?.response?.status || 0)
      if (status === 401) localStorage.removeItem('sso_access_token')
    }
    syncedToken = localStorage.getItem('sso_access_token') || ''
  }

  const token = localStorage.getItem('sso_access_token')
  if (token) return

  return navigateTo({
    path: '/login',
    query: {
      continue: to.fullPath,
    },
  })
})
