<template>
  <div class="app-layout">
    <header class="top-header">
      <div class="header-left">
        <button type="button" class="menu-btn" :aria-expanded="navOpen" aria-label="Menu" @click="navOpen = !navOpen">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
        </button>
        <UiLogo size="sm" mode="full" />
        <span v-if="isAdminPath" class="header-tag">Admin</span>
      </div>
      <div class="header-right">
        <NuxtLink v-if="email" to="/account" class="account-link">{{ email }}</NuxtLink>
        <NuxtLink :to="email ? '/account' : '/login'" class="avatar-circle" :title="email || 'Sign in'">{{ initial }}</NuxtLink>
      </div>
    </header>

    <div v-if="navOpen" class="nav-scrim" @click="navOpen = false" />
    <aside class="sidebar" :class="{ open: navOpen }">
      <nav v-if="access !== 'denied'" class="sidebar-nav">
        <NuxtLink to="/portal" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              <polyline points="9 22 9 12 15 12 15 22" />
            </svg>
          </div>
          Portal
        </NuxtLink>
        <NuxtLink to="/admin" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="3" width="7" height="7" />
              <rect x="14" y="3" width="7" height="7" />
              <rect x="14" y="14" width="7" height="7" />
              <rect x="3" y="14" width="7" height="7" />
            </svg>
          </div>
          Admin Home
        </NuxtLink>
        <NuxtLink to="/admin/access" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
          </div>
          Access Control
        </NuxtLink>
        <NuxtLink to="/admin/users" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          </div>
          Users
        </NuxtLink>
        <NuxtLink v-if="adminTenants.platform" to="/admin/accounts" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="8" r="4" />
              <path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />
            </svg>
          </div>
          Accounts
        </NuxtLink>
        <NuxtLink to="/admin/apps" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
              <line x1="8" y1="21" x2="16" y2="21" />
              <line x1="12" y1="17" x2="12" y2="21" />
            </svg>
          </div>
          Applications
        </NuxtLink>
        <NuxtLink to="/admin/billing" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="1" y="4" width="22" height="16" rx="2" ry="2" />
              <line x1="1" y1="10" x2="23" y2="10" />
            </svg>
          </div>
          Billing
        </NuxtLink>
        <NuxtLink to="/admin/webhooks" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" />
              <path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" />
              <path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" />
            </svg>
          </div>
          Webhooks
        </NuxtLink>
        <NuxtLink to="/admin/api-keys" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="7.5" cy="15.5" r="5.5" />
              <path d="m21 2-9.6 9.6" />
              <path d="m15.5 7.5 3 3L22 7l-3-3" />
            </svg>
          </div>
          API keys
        </NuxtLink>
        <NuxtLink to="/admin/migrations" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="17 1 21 5 17 9" />
              <path d="M3 11V9a4 4 0 0 1 4-4h14" />
              <polyline points="7 23 3 19 7 15" />
              <path d="M21 13v2a4 4 0 0 1-4 4H3" />
            </svg>
          </div>
          Migrations
        </NuxtLink>
        <NuxtLink to="/admin/audit" class="nav-item" active-class="active">
          <div class="nav-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="8" y1="13" x2="16" y2="13" />
              <line x1="8" y1="17" x2="16" y2="17" />
            </svg>
          </div>
          Audit log
        </NuxtLink>
      </nav>
    </aside>

    <main class="main-content">
      <div class="content-area">
        <h1 v-if="!isAdminPath" class="page-title">{{ pageTitle }}</h1>
        <div v-if="isAdminPath && access === 'checking'" class="access-state" role="status">{{ tr('正在确认管理权限…', 'Checking admin access…') }}</div>
        <div v-else-if="isAdminPath && access === 'denied'" class="access-state access-denied" role="alert">
          <h2>{{ tr('你没有管理后台的权限', 'You don’t have admin access') }}</h2>
          <p>{{ tr('管理后台只对应用管理员开放。如果你需要管理某个应用，请联系它的管理员给你分配 admin 角色。', 'The admin console is only for app administrators. If you need to manage an app, ask its administrator to give you the admin role.') }}</p>
          <div class="access-actions">
            <UiButton variant="primary" to="/account">{{ tr('回到账号中心', 'Go to your account') }}</UiButton>
          </div>
        </div>
        <slot v-else />
      </div>
    </main>
  </div>
</template>

<script setup lang="ts">
import { storedTokenClaims } from '~/utils/token-claims'

const route = useRoute()
// Accounts spans every app, so only platform admins get the link.
const { state: adminTenants, load: loadAdminTenants } = useAdminTenants()
const isAdminPath = computed(() => route.path.startsWith('/admin'))
const navOpen = ref(false)
const email = ref('')
const initial = computed(() => (email.value || '?').slice(0, 1).toUpperCase())
// Admin pages render only once /api/admin/tenants confirms the caller administers something:
// a signed-in user without the role gets one clear page instead of every card failing on its own.
const access = ref<'checking' | 'ok' | 'denied'>('checking')

const lang = ref<'zh' | 'en'>('en')
const tr = (zh: string, en: string) => (lang.value === 'zh' ? zh : en)

watch(
  () => route.fullPath,
  () => {
    navOpen.value = false
  },
)

onMounted(async () => {
  try {
    const saved = localStorage.getItem('sso_account_lang')
    lang.value = saved === 'zh' || saved === 'en' ? saved : (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
  } catch {}
  const claims = storedTokenClaims()
  email.value = typeof claims.email === 'string' ? claims.email : ''
  if (!isAdminPath.value) return
  if (!localStorage.getItem('sso_access_token')) {
    access.value = 'ok'
    return
  }
  try {
    await loadAdminTenants()
    access.value = 'ok'
  } catch (err: any) {
    const status = Number(err?.status || err?.statusCode || err?.response?.status || 0)
    access.value = status === 403 ? 'denied' : 'ok'
  }
})

const pageTitle = computed(() => {
  if (route.path.startsWith('/admin/access')) return 'Admin - Access Control'
  if (route.path.startsWith('/admin/users')) return 'Admin - Users'
  if (route.path.startsWith('/admin/accounts')) return 'Admin - Accounts'
  if (route.path.startsWith('/admin/audit')) return 'Admin - Audit log'
  if (route.path.startsWith('/admin/migrations')) return 'Admin - User migration'
  if (route.path.startsWith('/admin/webhooks')) return 'Admin - Webhooks'
  if (route.path.startsWith('/admin/api-keys')) return 'Admin - API keys'
  if (route.path.startsWith('/admin/apps')) return 'Admin - Applications'
  if (route.path.startsWith('/admin/billing')) return 'Admin - Billing'
  if (route.path.startsWith('/admin')) return 'Admin Console'
  if (route.path.startsWith('/portal')) return 'User Portal'
  return 'Identity Platform'
})
</script>

<style scoped>
.app-layout {
  display: flex;
  min-height: 100vh;
  background-color: #ffffff;
  color: #202124;
  font-family: 'Google Sans', 'Roboto', 'Inter', sans-serif;
}

.sidebar {
  width: 280px;
  background-color: #ffffff;
  display: flex;
  flex-direction: column;
  position: fixed;
  height: 100vh;
  left: 0;
  top: 0;
  padding-top: 64px;
}

.sidebar-nav {
  padding: 8px 0;
  flex: 1;
  display: flex;
  flex-direction: column;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 24px;
  height: 48px;
  color: #444746;
  font-size: 0.875rem;
  font-weight: 500;
  text-decoration: none;
  border-radius: 0 24px 24px 0;
  margin-right: 12px;
  transition: background-color 0.2s;
}

.nav-item:hover {
  background-color: #f7f9fc;
}

.nav-item.active {
  background-color: #e8f0fe;
  color: #1a73e8;
}

.nav-icon {
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.main-content {
  flex: 1;
  margin-left: 280px;
  display: flex;
  flex-direction: column;
}

.top-header {
  height: 64px;
  background-color: #ffffff;
  border-bottom: 1px solid #dadce0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 24px;
  position: fixed;
  top: 0;
  right: 0;
  left: 0;
  z-index: 100;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.google-logo {
  width: 24px;
  height: 24px;
}

.brand-name {
  font-size: 1.375rem;
  font-weight: 400;
  color: #5f6368;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.menu-btn {
  display: none;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: #444746;
  cursor: pointer;
  align-items: center;
  justify-content: center;
}

.header-tag {
  font-size: 0.75rem;
  font-weight: 500;
  color: #5f6368;
  border: 1px solid #dadce0;
  border-radius: 999px;
  padding: 2px 10px;
}

.account-link {
  font-size: 0.875rem;
  color: #444746;
  text-decoration: none;
}

.account-link:hover {
  text-decoration: underline;
}

.access-state {
  padding: 48px 0;
  color: #5f6368;
  font-size: 0.875rem;
}

.access-denied {
  max-width: 520px;
}

.access-denied h2 {
  font-size: 1.375rem;
  font-weight: 400;
  color: #1f1f1f;
  margin: 0 0 8px;
}

.access-denied p {
  line-height: 1.6;
  margin: 0 0 20px;
}

.nav-scrim {
  display: none;
}

.avatar-circle {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background-color: #1a73e8;
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 500;
  font-size: 0.875rem;
}

.content-area {
  padding: 104px 48px 48px; /* 64px header + 40px padding */
  max-width: 1200px;
  width: 100%;
}

.page-title {
  font-size: 1.75rem;
  font-weight: 400;
  margin-bottom: 24px;
  color: #1f1f1f;
}

/* Narrow screens: the sidebar becomes a drawer behind the menu button. */
@media (max-width: 900px) {
  .menu-btn {
    display: inline-flex;
  }

  .account-link {
    display: none;
  }

  .sidebar {
    z-index: 120;
    transform: translateX(-100%);
    transition: transform 0.2s ease;
    box-shadow: none;
    padding-top: 64px;
    overflow-y: auto;
  }

  .sidebar.open {
    transform: none;
    box-shadow: 0 8px 24px rgba(26, 18, 11, 0.12);
  }

  .nav-scrim {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 110;
    background: rgba(26, 18, 11, 0.25);
  }

  .main-content {
    margin-left: 0;
    min-width: 0;
  }

  .content-area {
    padding: 84px 16px 32px;
  }

  .top-header {
    padding: 0 12px;
  }
}
</style>
