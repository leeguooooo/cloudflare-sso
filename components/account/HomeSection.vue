<template>
  <div class="summary-grid">
    <div class="summary-item">
      <span class="summary-label">{{ tr('登录邮箱', 'Sign-in email') }}</span>
      <strong class="summary-value">{{ center?.profile.email || tr('未设置', 'Not set') }}</strong>
      <small :class="center?.profile.email_verified ? 'summary-ok' : 'summary-warn'">
        {{ center?.profile.email_verified ? tr('已验证', 'Verified') : tr('未验证', 'Not verified') }}
      </small>
    </div>
    <UiButton unstyled type="button" class="summary-item summary-link" @click="goSection('linked')">
      <span class="summary-label">{{ tr('登录方式', 'Sign-in methods') }}</span>
      <strong class="summary-value">{{ methodsText }}</strong>
      <small>{{ tr('管理 →', 'Manage →') }}</small>
    </UiButton>
    <UiButton unstyled type="button" class="summary-item summary-link" @click="goSection('share')">
      <span class="summary-label">{{ tr('用过的应用', 'Apps you use') }}</span>
      <strong class="summary-value">{{ appsText }}</strong>
      <small>{{ tr('查看 →', 'View →') }}</small>
    </UiButton>
  </div>
  <p v-if="center?.profile.gaid" class="account-id">
    {{ tr('账号 ID（联系客服时提供）', 'Account ID (for support)') }}：<code>{{ center.profile.gaid }}</code>
  </p>
</template>

<script setup lang="ts">
const { tr, center, goSection } = useAccountCenter()

const methodsText = computed(() => {
  const providers = (center.value?.linked_identities || []).map((item) => item.provider)
  const names = [tr('邮箱', 'Email'), ...providers.map((p) => ({ apple: 'Apple', google: 'Google', github: 'GitHub', wechat: tr('微信', 'WeChat') })[p] || p)]
  return [...new Set(names)].join(' · ')
})

const appsText = computed(() => {
  const clients = center.value?.sharing.clients || []
  if (!clients.length) return tr('还没有', 'None yet')
  const names = [...new Set(clients.map((c) => c.client_name || c.client_id))]
  return names.length > 3 ? tr(`${names.slice(0, 3).join('、')} 等 ${names.length} 个`, `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`) : names.join(tr('、', ', '))
})
</script>
