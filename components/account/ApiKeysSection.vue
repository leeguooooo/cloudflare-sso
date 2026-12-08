<template>
  <div class="keys-section">
    <div v-if="createdKey" class="key-reveal" role="status">
      <strong>{{ tr('密钥已创建。请现在复制保存，关闭后就再也看不到了。', 'Key created. Copy it now — once you close this, it can’t be shown again.') }}</strong>
      <div class="key-reveal-row">
        <code class="key-text">{{ createdKey }}</code>
        <UiButton variant="primary" size="sm" class="nowrap" @click="copyKey">{{ copied ? tr('已复制', 'Copied') : tr('复制', 'Copy') }}</UiButton>
      </div>
      <p v-if="copyFailed" class="key-hint">{{ tr('没能自动复制，请手动选中上面的密钥复制。', 'Couldn’t copy automatically. Select the key above and copy it by hand.') }}</p>
      <div>
        <UiButton variant="ghost" size="sm" @click="closeReveal">{{ tr('我已保存，关闭', 'I’ve saved it, close') }}</UiButton>
      </div>
    </div>

    <div v-if="reauth" class="reauth-row">
      <span>{{ tr('为了安全，创建密钥前需要你在 15 分钟内登录过。', 'For your security, you need to have signed in within the last 15 minutes to create a key.') }}</span>
      <UiButton variant="ghost" size="sm" @click="reauthenticate('/account?section=apikeys')">{{ tr('重新验证身份', 'Verify it’s you') }}</UiButton>
    </div>

    <div v-if="loading" class="keys-state" role="status">
      {{ slowLoad ? tr('还在加载，应用多的账号要多等几秒…', 'Still loading — accounts with many apps take a few more seconds…') : tr('正在加载密钥…', 'Loading keys…') }}
    </div>

    <div v-else-if="loadError" class="keys-state keys-state-error" role="alert">
      <span>{{ loadError }}</span>
      <UiButton variant="ghost" size="sm" @click="load">{{ tr('重试', 'Try again') }}</UiButton>
    </div>

    <template v-else>
      <p v-if="statusText" class="key-status" role="status">{{ statusText }}</p>

      <div v-if="activeKeys.length" class="list-wrap">
        <div v-for="key in activeKeys" :key="key.id" class="list-item key-row">
          <div class="key-main">
            <div class="key-title">
              <strong>{{ key.name }}</strong>
              <UiBadge variant="success" :label="tr('有效', 'Active')" />
            </div>
            <p class="key-meta">{{ key.tenant_name || key.tenant_id }} · <code>{{ key.prefix }}_…</code></p>
            <div class="scope-chips">
              <code v-for="scope in key.scopes" :key="scope" class="scope-chip">{{ scope }}</code>
            </div>
            <small>{{ keyDates(key) }}</small>
          </div>
          <div class="list-actions key-actions">
            <template v-if="confirmingId === key.id">
              <span class="key-confirm-text">{{ tr('撤销后，用这个密钥的脚本会立刻失效。', 'Anything using this key stops working right away.') }}</span>
              <UiButton variant="danger" size="sm" class="nowrap" :loading="busy" @click="revoke(key)">{{ tr('确认撤销', 'Revoke') }}</UiButton>
              <UiButton variant="ghost" size="sm" class="nowrap" :disabled="busy" @click="confirmingId = ''">{{ tr('取消', 'Cancel') }}</UiButton>
            </template>
            <UiButton v-else variant="outline" size="sm" class="nowrap" :disabled="busy" @click="confirmingId = key.id">{{ tr('撤销', 'Revoke') }}</UiButton>
          </div>
        </div>
      </div>
      <p v-else-if="apps.length" class="empty-text">{{ tr('还没有密钥。在下面选好应用和权限就能创建。', 'No keys yet. Pick an app and permissions below to create one.') }}</p>

      <details v-if="inactiveKeys.length" class="inactive-keys">
        <summary>{{ tr(`已撤销或已过期（${inactiveKeys.length}）`, `Revoked or expired (${inactiveKeys.length})`) }}</summary>
        <div class="list-wrap">
          <div v-for="key in inactiveKeys" :key="key.id" class="list-item key-row key-row-inactive">
            <div class="key-main">
              <div class="key-title">
                <strong>{{ key.name }}</strong>
                <UiBadge variant="neutral" :label="key.status === 'revoked' ? tr('已撤销', 'Revoked') : tr('已过期', 'Expired')" />
              </div>
              <p class="key-meta">{{ key.tenant_name || key.tenant_id }} · <code>{{ key.prefix }}_…</code> · {{ key.scopes.join(', ') }}</p>
              <small>{{ keyDates(key) }}</small>
            </div>
          </div>
        </div>
      </details>

      <div class="key-create">
        <h3>{{ tr('创建密钥', 'Create a key') }}</h3>
        <div v-if="!apps.length" class="keys-empty">
          <strong>{{ tr('现在还不能创建密钥', 'You can’t create a key yet') }}</strong>
          <p>
            {{ tr('密钥只能做你本人在某个应用里能做的事，而你目前在各个应用里都还没有可以交给密钥的权限。需要的话，请应用的管理员先给你分配角色，再回到这里。', 'A key can only do what you can do in an app, and right now you don’t hold any permission a key could use. Ask the app’s administrator to give you a role, then come back here.') }}
          </p>
        </div>
        <form v-else class="key-form" @submit.prevent="create">
          <UiSelect v-model="form.tenantId" :label="tr('应用', 'App')">
            <option v-for="app in apps" :key="app.tenant_id" :value="app.tenant_id">{{ app.name }}</option>
          </UiSelect>
          <UiInput v-model="form.name" :label="tr('名称', 'Name')" :placeholder="tr('例如：截图上传脚本', 'e.g. screenshot uploader')" maxlength="80" />
          <fieldset class="scope-picker">
            <legend>
              {{ tr('权限', 'Permissions') }}
              <small>{{ tr('至少选一项；只列出你在这个应用里有的权限', 'Pick at least one; only permissions you hold in this app are listed') }}</small>
            </legend>
            <label v-for="perm in currentApp?.perms || []" :key="perm" class="scope-option" :class="{ checked: form.scopes.includes(perm) }">
              <input type="checkbox" :checked="form.scopes.includes(perm)" @change="toggle(perm, ($event.target as HTMLInputElement).checked)" />
              <code>{{ perm }}</code>
            </label>
          </fieldset>
          <UiSelect v-model="form.days" :label="tr('有效期', 'Expires')">
            <option value="">{{ tr('永不过期', 'Never') }}</option>
            <option value="30">{{ tr('30 天', '30 days') }}</option>
            <option value="90">{{ tr('90 天', '90 days') }}</option>
            <option value="365">{{ tr('1 年', '1 year') }}</option>
          </UiSelect>
          <p v-if="errorText" class="merge-refusal" role="alert">{{ errorText }}</p>
          <div class="key-submit">
            <UiButton type="submit" variant="primary" :loading="busy" :disabled="!canCreate">{{ tr('创建密钥', 'Create key') }}</UiButton>
            <small v-if="!canCreate && !busy">{{ !form.name.trim() ? tr('先填名称', 'Enter a name first') : tr('至少选一项权限', 'Pick at least one permission') }}</small>
          </div>
        </form>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
type ApiKey = {
  id: string
  tenant_id: string
  tenant_name?: string
  name: string
  prefix: string
  scopes: string[]
  status: 'active' | 'revoked' | 'expired'
  created_at: number
  expires_at: number | null
  revoked_at?: number | null
  last_used_at: number | null
}
type App = { tenant_id: string; name: string; perms: string[] }

const config = useRuntimeConfig()
const { tr, withAuthFetch, reauthenticate, formatDate, explainError, isReauthError } = useAccountCenter()

const keys = ref<ApiKey[]>([])
const apps = ref<App[]>([])
const loading = ref(true)
const loadError = ref('')
const busy = ref(false)
const reauth = ref(false)
const errorText = ref('')
const statusText = ref('')
const createdKey = ref('')
const copied = ref(false)
const copyFailed = ref(false)
const confirmingId = ref('')
const form = reactive({ tenantId: '', name: '', scopes: [] as string[], days: '' })
const currentApp = computed(() => apps.value.find((app) => app.tenant_id === form.tenantId))
const activeKeys = computed(() => keys.value.filter((key) => key.status === 'active'))
const inactiveKeys = computed(() => keys.value.filter((key) => key.status !== 'active'))
const canCreate = computed(() => Boolean(form.name.trim() && form.scopes.length))

watch(
  () => form.tenantId,
  () => {
    form.scopes = []
  },
)

const api = <T,>(body?: Record<string, unknown>) =>
  withAuthFetch<T>(`${config.public.apiBase}/account/api-keys`, body ? { method: 'POST', body } : {})

/** last_used_at is recorded at most once an hour, so it is shown as a rough age. */
const lastUsedText = (seconds: number | null) => {
  if (!seconds) return tr('还没用过', 'never used')
  const age = Math.max(0, Date.now() / 1000 - seconds)
  if (age < 3600) return tr('最近 1 小时内用过', 'used in the last hour')
  if (age < 86400) return tr(`${Math.floor(age / 3600)} 小时前用过`, `used ${Math.floor(age / 3600)} h ago`)
  if (age < 30 * 86400) return tr(`${Math.floor(age / 86400)} 天前用过`, `used ${Math.floor(age / 86400)} days ago`)
  return tr(`${formatDate(seconds)} 用过`, `last used ${formatDate(seconds)}`)
}

const keyDates = (key: ApiKey) => {
  const parts = [tr(`${formatDate(key.created_at)} 创建`, `Created ${formatDate(key.created_at)}`), lastUsedText(key.last_used_at)]
  if (key.status === 'revoked' && key.revoked_at) parts.push(tr(`${formatDate(key.revoked_at)} 撤销`, `revoked ${formatDate(key.revoked_at)}`))
  else if (key.expires_at) parts.push(key.status === 'expired' ? tr(`${formatDate(key.expires_at)} 已过期`, `expired ${formatDate(key.expires_at)}`) : tr(`${formatDate(key.expires_at)} 到期`, `expires ${formatDate(key.expires_at)}`))
  else parts.push(tr('永不过期', 'never expires'))
  return parts.join(' · ')
}

const toggle = (perm: string, on: boolean) => {
  form.scopes = on ? [...new Set([...form.scopes, perm])] : form.scopes.filter((p) => p !== perm)
}

const slowLoad = ref(false)
let slowTimer: ReturnType<typeof setTimeout> | undefined

const load = async () => {
  loading.value = true
  loadError.value = ''
  slowLoad.value = false
  clearTimeout(slowTimer)
  slowTimer = setTimeout(() => (slowLoad.value = true), 3000)
  try {
    const data = await api<{ keys: ApiKey[]; apps: App[] }>()
    keys.value = data.keys
    apps.value = data.apps
    if (!data.apps.some((app) => app.tenant_id === form.tenantId)) form.tenantId = data.apps[0]?.tenant_id || ''
  } catch (err) {
    loadError.value = explainError(err, tr('密钥列表没有加载出来，请稍后重试。', 'Your keys didn’t load. Try again in a moment.'))
  } finally {
    clearTimeout(slowTimer)
    loading.value = false
  }
}

onBeforeUnmount(() => clearTimeout(slowTimer))

const create = async () => {
  if (!canCreate.value) return
  busy.value = true
  errorText.value = ''
  statusText.value = ''
  try {
    const data = await api<{ key: string }>({
      action: 'create',
      tenant_id: form.tenantId,
      name: form.name.trim(),
      scopes: form.scopes,
      expires_in_days: form.days ? Number(form.days) : undefined,
    })
    createdKey.value = data.key
    copied.value = false
    copyFailed.value = false
    form.name = ''
    form.scopes = []
    await load()
    if (process.client) window.scrollTo({ top: (document.querySelector('.key-reveal') as HTMLElement | null)?.offsetTop ?? 0, behavior: 'smooth' })
  } catch (err) {
    if (isReauthError(err)) reauth.value = true
    else errorText.value = explainError(err, tr('没能创建密钥，请稍后再试。', 'Couldn’t create the key. Try again later.'))
  } finally {
    busy.value = false
  }
}

const revoke = async (key: ApiKey) => {
  busy.value = true
  errorText.value = ''
  statusText.value = ''
  try {
    await api({ action: 'revoke', id: key.id })
    confirmingId.value = ''
    await load()
    statusText.value = tr(`「${key.name}」已撤销。`, `“${key.name}” was revoked.`)
  } catch (err) {
    statusText.value = explainError(err, tr('没能撤销，请稍后再试。', 'Couldn’t revoke the key. Try again later.'))
  } finally {
    busy.value = false
  }
}

const copyKey = async () => {
  try {
    await navigator.clipboard.writeText(createdKey.value)
    copied.value = true
    copyFailed.value = false
  } catch {
    copyFailed.value = true
  }
}

const closeReveal = () => {
  createdKey.value = ''
  copied.value = false
  copyFailed.value = false
}

onMounted(() => {
  void load()
})
</script>

<style scoped>
.keys-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.key-reveal {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border: 2px solid var(--color-primary-600);
  border-radius: var(--radius-lg);
  background: var(--color-primary-50);
}
.key-reveal-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.key-text {
  flex: 1;
  min-width: 0;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--color-surface);
  border: 1px solid var(--color-neutral-200);
  font-size: 0.85rem;
  word-break: break-all;
  user-select: all;
}
.key-hint,
.key-status {
  margin: 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}
.keys-state {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-tertiary);
}
.keys-state-error {
  color: var(--color-danger, #c5221f);
}
.key-row {
  align-items: flex-start;
}
.key-main {
  min-width: 0;
  flex: 1;
}
.key-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.key-title strong {
  overflow-wrap: anywhere;
}
.key-meta code {
  font-size: 0.8rem;
}
.scope-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0 4px;
}
.scope-chip {
  font-size: 0.76rem;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--color-surface);
  border: 1px solid var(--color-neutral-200);
  color: var(--color-text-secondary);
}
.key-actions {
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
  max-width: 50%;
}
.key-confirm-text {
  font-size: 0.8rem;
  color: var(--color-text-secondary);
  flex-basis: 100%;
  text-align: right;
}
.nowrap {
  white-space: nowrap;
}
.key-row-inactive {
  opacity: 0.75;
}
.inactive-keys summary {
  cursor: pointer;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}
.key-create {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 16px;
  border-top: 1px solid var(--color-neutral-200);
}
.key-create h3 {
  margin: 0;
  font-weight: 500;
  font-size: var(--font-size-base);
}
.keys-empty {
  padding: 16px;
  border: 1px dashed var(--color-neutral-300);
  border-radius: var(--radius-lg);
  background: var(--color-neutral-50);
}
.keys-empty p {
  margin: 6px 0 0;
  font-size: var(--font-size-sm);
  line-height: 1.6;
  color: var(--color-text-secondary);
}
.key-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 520px;
}
.scope-picker {
  border: 0;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.scope-picker legend {
  padding: 0;
  margin-bottom: 8px;
  font-size: var(--font-size-sm);
  font-weight: 500;
  color: var(--color-text-secondary);
}
.scope-picker legend small {
  display: block;
  font-weight: 400;
  color: var(--color-text-tertiary);
  margin-top: 2px;
}
.scope-option {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border: 1px solid var(--color-neutral-300);
  border-radius: var(--radius-full);
  background: var(--color-surface);
  cursor: pointer;
  font-size: 0.85rem;
}
.scope-option.checked {
  border-color: var(--color-primary-600);
  background: var(--color-primary-50);
}
.scope-option input {
  margin: 0;
  accent-color: var(--color-primary-600);
}
.key-submit {
  display: flex;
  align-items: center;
  gap: 12px;
}
.key-submit small {
  color: var(--color-text-tertiary);
  font-size: 0.8rem;
}
@media (max-width: 680px) {
  .key-row {
    flex-direction: column;
  }
  .key-actions {
    max-width: none;
    justify-content: flex-start;
  }
  .key-confirm-text {
    text-align: left;
  }
  .key-reveal-row {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
