<template>
  <div class="section-stack">
    <AccountPasskeysBlock v-if="!activePanel" />
    <AccountTwoStepBlock v-if="!activePanel" />
    <AccountSignInAlertsBlock v-if="!activePanel && center?.email_enabled" />
    <div v-if="activePanel !== 'activity'" class="stack-block">
      <h3>{{ tr('设备与会话', 'Devices & sessions') }}</h3>
      <p class="block-hint">{{ tr('这些设备上登录着你的账号。看到不认识的，点「退出登录」让它下线。', 'Your account is signed in on these devices. If you don’t recognize one, sign it out.') }}</p>
      <div v-if="otherActiveSessions.length" class="inline-actions">
        <UiButton variant="ghost" size="sm" :loading="revokingBulk === 'others'" @click="revokeOtherSessions">
          {{ tr(`退出其他所有设备（${otherActiveSessions.length}）`, `Sign out all other devices (${otherActiveSessions.length})`) }}
        </UiButton>
      </div>
      <div v-if="center?.sessions.length" class="list-wrap">
        <div v-for="session in shownSessions" :key="session.id" class="list-item">
          <div>
            <strong>{{ deviceLabel(session.device_label) }}</strong>
            <p>{{ [session.client_name || session.client_id || tr('未知应用', 'Unknown app'), session.ip].filter(Boolean).join(' · ') }}</p>
            <small>{{ tr(`${formatDateTime(session.created_at)} 登录`, `Signed in ${formatDateTime(session.created_at)}`) }}</small>
          </div>
          <div class="list-actions">
            <span v-if="session.is_current" class="tag-current">{{ tr('当前设备', 'This device') }}</span>
            <span v-else-if="session.revoked_at" class="tag-muted">{{ tr('已撤销', 'Revoked') }}</span>
            <UiButton
              v-else
              variant="ghost"
              size="sm"
              :loading="revokingSessionId === session.id"
              @click="revokeSession(session.id)"
            >
              {{ tr('退出登录', 'Sign out') }}
            </UiButton>
          </div>
        </div>
      </div>
      <div v-if="hiddenSessionCount" class="inline-actions">
        <UiButton variant="ghost" size="sm" @click="showAllSessions = true">{{ tr(`显示其余 ${hiddenSessionCount} 个`, `Show ${hiddenSessionCount} more`) }}</UiButton>
      </div>
      <p v-if="!center?.sessions.length" class="empty-text">{{ tr('暂无设备会话记录', 'No device sessions yet') }}</p>
    </div>

    <div v-if="activePanel !== 'sessions'" class="stack-block">
      <h3>{{ tr('近期活动', 'Recent activity') }}</h3>
      <p class="block-hint">{{ tr('登录、退出和账号设置的改动。不认识的记录，请马上改密码并退出其他设备。', 'Sign-ins, sign-outs and changes to your account. If something looks unfamiliar, change your password and sign out other devices.') }}</p>
      <div v-if="activity.length" class="list-wrap">
        <div
          v-for="entry in activity"
          :key="`${entry.action}-${entry.created_at}`"
          class="list-item"
        >
          <div>
            <strong>{{ activityLabel(entry.action) }}</strong>
            <p>{{ [deviceLabel(simplifyUserAgent(entry.user_agent)), entry.ip].filter(Boolean).join(' · ') }}</p>
            <small>{{ formatDateTime(entry.created_at) }}</small>
          </div>
        </div>
      </div>
      <p v-else class="empty-text">{{ tr('暂无活动记录', 'No activity yet') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
const {
  tr,
  loading,
  center,
  revokingSessionId,
  revokingBulk,
  activePanel,
  revokeSession,
  otherActiveSessions,
  revokeOtherSessions,
  simplifyUserAgent,
  formatDateTime,
} = useAccountCenter()

// The current device first; long lists are folded after a few entries.
const showAllSessions = ref(false)
const sortedSessions = computed(() => [...(center.value?.sessions || [])].sort((a, b) => Number(b.is_current) - Number(a.is_current)))
const shownSessions = computed(() => (showAllSessions.value || activePanel.value === 'sessions' ? sortedSessions.value : sortedSessions.value.slice(0, 5)))
const hiddenSessionCount = computed(() => sortedSessions.value.length - shownSessions.value.length)

// Token refreshes happen every few minutes in the background; listing them buries the events people care about.
const activity = computed(() => (center.value?.recent_activity || []).filter((entry) => entry.action !== 'auth.refresh').slice(0, 12))

const ACTIVITY_LABELS: Record<string, [string, string]> = {
  'auth.login': ['登录', 'Signed in'],
  'auth.apple_native': ['用 Apple 登录', 'Signed in with Apple'],
  'auth.wechat_miniprogram': ['在微信小程序里登录', 'Signed in from a WeChat mini program'],
  'auth.logout': ['退出登录', 'Signed out'],
  'auth.logout.rp': ['在应用里退出登录', 'Signed out from an app'],
  'auth.login_failed': ['登录失败：密码不对', 'Failed sign-in: wrong password'],
  'auth.mfa_challenge': ['要求输入两步验证码', 'Asked for a 2-Step Verification code'],
  'auth.mfa_failed': ['两步验证码不对', 'Wrong 2-Step Verification code'],
  'auth.passkey_failed': ['通行密钥登录失败', 'Failed passkey sign-in'],
  'auth.register': ['注册账号', 'Created the account'],
  'auth.super_admin': ['以超级管理员身份登录', 'Signed in as super admin'],
  'auth.tenant_switch': ['切换到另一个应用', 'Switched to another app'],
  'auth.provision_tenant_user': ['第一次登录一个应用', 'First sign-in to an app'],
  'auth.token.authorization_code': ['登录了一个应用', 'Signed in to an app'],
  'auth.token.device_code': ['允许一台设备登录', 'Approved a device sign-in'],
  'auth.token.revoke': ['应用退出登录', 'An app signed out'],
  'account.password.reset_requested': ['申请重置密码', 'Requested a password reset'],
  'account.password.reset': ['重置了密码', 'Reset the password'],
  'account.profile.update': ['修改了个人信息', 'Updated personal info'],
  'account.preferences.update': ['修改了提醒设置', 'Changed notification settings'],
  'account.email.change_requested': ['申请更换登录邮箱', 'Requested an email change'],
  'account.email.changed': ['更换了登录邮箱', 'Changed the sign-in email'],
  'account.email.verified': ['验证了邮箱', 'Verified the email'],
  'account.email_claimed_by_provider': ['第三方账号确认了邮箱', 'A linked account confirmed the email'],
  'account.mfa.enable': ['开启了两步验证', 'Turned on 2-Step Verification'],
  'account.mfa.disable': ['关闭了两步验证', 'Turned off 2-Step Verification'],
  'account.mfa.regenerate_recovery_codes': ['重新生成了备用码', 'Generated new backup codes'],
  'account.passkey.add': ['添加了通行密钥', 'Added a passkey'],
  'account.passkey.delete': ['删除了通行密钥', 'Removed a passkey'],
  'account.session.revoke': ['退出了一台设备', 'Signed out a device'],
  'account.linked.unlink': ['解绑了第三方账号', 'Unlinked an account'],
  'account.merge': ['合并了账号', 'Merged accounts'],
  'account.export': ['下载了账号数据', 'Downloaded account data'],
  'api_key.create': ['创建了 API 密钥', 'Created an API key'],
  'api_key.revoke': ['撤销了 API 密钥', 'Revoked an API key'],
}
const activityLabel = (action: string) => {
  const known = ACTIVITY_LABELS[action]
  if (known) return tr(known[0], known[1])
  if (action.startsWith('auth.')) return tr('登录相关操作', 'Sign-in event')
  if (action.startsWith('account.')) return tr('账号设置改动', 'Account change')
  return action
}

const deviceLabel = (label: string) => {
  if (!label || label === 'Unknown browser' || label === 'Browser session') return tr('浏览器', 'Browser')
  return label.replace(/ browser$/, tr(' 浏览器', ' browser'))
}
</script>
