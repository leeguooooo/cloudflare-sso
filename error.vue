<template>
  <main class="error-page">
    <section class="error-card" role="alert">
      <UiLogo size="md" mode="icon" />
      <p class="error-code">{{ notFound ? '404' : statusCode || tr('出错了', 'Error') }}</p>
      <h1>{{ notFound ? tr('这个页面不存在', 'This page doesn’t exist') : tr('页面出了点问题', 'Something went wrong') }}</h1>
      <p class="error-text">
        {{
          notFound
            ? tr('链接可能写错了，或者页面已经移走。', 'The link may be mistyped, or the page has moved.')
            : tr('刷新一下通常就好了。一直这样的话，重新登录一次。', 'Refreshing usually fixes it. If it keeps happening, sign in again.')
        }}
      </p>
      <div class="error-actions">
        <UiButton v-if="!notFound" variant="primary" @click="reload">{{ tr('刷新', 'Refresh') }}</UiButton>
        <UiButton :variant="notFound ? 'primary' : 'outline'" @click="go('/account')">{{ tr('回到账号中心', 'Go to your account') }}</UiButton>
        <UiButton v-if="!notFound" variant="ghost" @click="go(loginPath)">{{ tr('重新登录', 'Sign in again') }}</UiButton>
      </div>
    </section>
  </main>
</template>

<script setup lang="ts">
const props = defineProps<{ error?: { statusCode?: number; message?: string } | null }>()

const lang = (() => {
  if (typeof window === 'undefined') return 'zh'
  try {
    const saved = localStorage.getItem('sso_account_lang')
    if (saved === 'zh' || saved === 'en') return saved
  } catch {}
  return (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
})()
const tr = (zh: string, en: string) => (lang === 'en' ? en : zh)

const statusCode = computed(() => Number(props.error?.statusCode || 0) || 0)
const notFound = computed(() => statusCode.value === 404)

/** Back to sign-in, returning to this page afterwards (same-origin paths only). */
const loginPath = computed(() => {
  if (typeof window === 'undefined') return '/login'
  const here = window.location.pathname + window.location.search
  const back = here.startsWith('/') && !here.startsWith('//') && !here.startsWith('/api/') && !here.startsWith('/login') ? here : '/account'
  return `/login?continue=${encodeURIComponent(back)}`
})

const go = (path: string) => clearError({ redirect: path })
const reload = () => window.location.reload()
</script>

<style scoped>
.error-page {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--color-background);
  color: var(--color-text-primary);
  font-family: var(--font-family-sans);
}

.error-card {
  width: min(460px, 100%);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 36px 28px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xl);
  background: var(--color-surface);
  box-shadow: var(--shadow-sm);
}

.error-code {
  margin: 8px 0 0;
  font-size: 0.8rem;
  letter-spacing: 0.08em;
  color: var(--color-text-tertiary);
}

h1 {
  margin: 0;
  font-size: 1.4rem;
  font-weight: 500;
}

.error-text {
  margin: 0;
  font-size: var(--font-size-sm);
  line-height: 1.6;
  color: var(--color-text-secondary);
}

.error-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 12px;
}
</style>
