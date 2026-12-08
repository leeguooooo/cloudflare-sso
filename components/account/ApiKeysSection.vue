<template>
  <div class="stack-block">
    <p class="block-hint">
      {{ tr('API 密钥给脚本、命令行工具和自动化用，代表你本人调用某个应用。密钥能做的事永远不超过你在那个应用里当前的权限：你的角色被收回、账号被停用或密钥被撤销后立刻失效。', 'API keys let scripts, command-line tools and automations act as you in one app. A key can never do more than you can do there right now: it stops working as soon as your role is removed, your account is suspended or the key is revoked.') }}
    </p>

    <div v-if="reauth" class="reauth-row">
      <span>{{ tr('为了安全，创建密钥前需要你在 15 分钟内登录过。', 'For your security, you need to have signed in within the last 15 minutes to create a key.') }}</span>
      <UiButton variant="ghost" size="sm" @click="reauthenticate('/account?section=apikeys')">{{ tr('重新验证身份', 'Verify it’s you') }}</UiButton>
    </div>

    <div v-if="createdKey" class="list-item">
      <div>
        <strong>{{ tr('新密钥（只显示这一次，请现在复制保存）', 'New key — copy it now, it is not shown again') }}</strong>
        <p><code class="key-text">{{ createdKey }}</code></p>
      </div>
      <div class="list-actions">
        <UiButton variant="ghost" size="sm" @click="copyKey">{{ tr('复制', 'Copy') }}</UiButton>
        <UiButton variant="ghost" size="sm" @click="createdKey = ''">{{ tr('完成', 'Done') }}</UiButton>
      </div>
    </div>

    <div v-if="keys.length" class="list-wrap">
      <div v-for="key in keys" :key="key.id" class="list-item">
        <div>
          <strong>{{ key.name }}</strong>
          <p>{{ key.tenant_name || key.tenant_id }} · <code>{{ key.prefix }}_…</code> · {{ key.scopes.join(', ') }}</p>
          <small>
            {{ statusLabel(key) }} · {{ tr(`${formatDateTime(key.created_at)} 创建`, `Created ${formatDateTime(key.created_at)}`) }}
            · {{ key.last_used_at ? tr(`${formatDateTime(key.last_used_at)} 前后用过`, `Last used around ${formatDateTime(key.last_used_at)}`) : tr('还没用过', 'Never used') }}
            <template v-if="key.expires_at"> · {{ tr(`${formatDateTime(key.expires_at)} 到期`, `Expires ${formatDateTime(key.expires_at)}`) }}</template>
          </small>
        </div>
        <div class="list-actions">
          <UiButton v-if="key.status === 'active'" variant="ghost" size="sm" :disabled="busy" @click="revoke(key)">{{ tr('撤销', 'Revoke') }}</UiButton>
        </div>
      </div>
    </div>
    <p v-else-if="!loading" class="empty-text">{{ tr('还没有 API 密钥。', 'No API keys yet.') }}</p>

    <h3>{{ tr('创建密钥', 'Create a key') }}</h3>
    <p v-if="!loading && !apps.length" class="empty-text">{{ tr('你在任何应用里都还没有可以授予密钥的权限。', 'You don’t hold any permission in an app that a key could use.') }}</p>
    <form v-else class="stack-block" @submit.prevent="create">
      <label>
        {{ tr('应用', 'App') }}
        <select v-model="form.tenantId" class="search-input-field">
          <option v-for="app in apps" :key="app.tenant_id" :value="app.tenant_id">{{ app.name }}</option>
        </select>
      </label>
      <UiInput v-model="form.name" :label="tr('名称', 'Name')" :placeholder="tr('例如：截图上传脚本', 'e.g. screenshot uploader')" />
      <div>
        <span>{{ tr('权限', 'Permissions') }}</span>
        <UiCheckbox
          v-for="perm in currentApp?.perms || []"
          :key="perm"
          :label="perm"
          :model-value="form.scopes.includes(perm)"
          @update:model-value="toggle(perm, $event)"
        />
      </div>
      <label>
        {{ tr('有效期', 'Expires') }}
        <select v-model="form.days" class="search-input-field">
          <option value="">{{ tr('不过期', 'Never') }}</option>
          <option value="30">{{ tr('30 天', '30 days') }}</option>
          <option value="90">{{ tr('90 天', '90 days') }}</option>
          <option value="365">{{ tr('1 年', '1 year') }}</option>
        </select>
      </label>
      <p v-if="errorText" class="merge-refusal">{{ errorText }}</p>
      <div class="inline-actions">
        <UiButton type="submit" variant="primary" size="sm" :loading="busy" :disabled="!form.name.trim() || !form.scopes.length">{{ tr('创建', 'Create') }}</UiButton>
      </div>
    </form>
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
  last_used_at: number | null
}
type App = { tenant_id: string; name: string; perms: string[] }

const config = useRuntimeConfig()
const { tr, withAuthFetch, reauthenticate, notice, formatDateTime, explainError, isReauthError } = useAccountCenter()

const keys = ref<ApiKey[]>([])
const apps = ref<App[]>([])
const loading = ref(true)
const busy = ref(false)
const reauth = ref(false)
const errorText = ref('')
const createdKey = ref('')
const form = reactive({ tenantId: '', name: '', scopes: [] as string[], days: '' })
const currentApp = computed(() => apps.value.find((app) => app.tenant_id === form.tenantId))

watch(
  () => form.tenantId,
  () => {
    form.scopes = []
  },
)

const api = <T>(body?: Record<string, unknown>) =>
  withAuthFetch<T>(`${config.public.apiBase}/account/api-keys`, body ? { method: 'POST', body } : {})

const statusLabel = (key: ApiKey) =>
  key.status === 'active' ? tr('有效', 'Active') : key.status === 'revoked' ? tr('已撤销', 'Revoked') : tr('已过期', 'Expired')

const toggle = (perm: string, on: boolean) => {
  form.scopes = on ? [...new Set([...form.scopes, perm])] : form.scopes.filter((p) => p !== perm)
}

const load = async () => {
  loading.value = true
  try {
    const data = await api<{ keys: ApiKey[]; apps: App[] }>()
    keys.value = data.keys
    apps.value = data.apps
    if (!form.tenantId && data.apps.length) form.tenantId = data.apps[0].tenant_id
  } catch (err) {
    errorText.value = explainError(err, tr('加载失败', 'Couldn’t load API keys'))
  } finally {
    loading.value = false
  }
}

const create = async () => {
  busy.value = true
  errorText.value = ''
  try {
    const data = await api<{ key: string }>({
      action: 'create',
      tenant_id: form.tenantId,
      name: form.name.trim(),
      scopes: form.scopes,
      expires_in_days: form.days ? Number(form.days) : undefined,
    })
    createdKey.value = data.key
    form.name = ''
    form.scopes = []
    await load()
  } catch (err) {
    if (isReauthError(err)) reauth.value = true
    else errorText.value = explainError(err, tr('创建失败，请稍后再试', 'Couldn’t create the key. Try again later.'))
  } finally {
    busy.value = false
  }
}

const revoke = async (key: ApiKey) => {
  if (!window.confirm(tr(`撤销「${key.name}」？用它的脚本会立刻无法使用。`, `Revoke “${key.name}”? Anything using it stops working right away.`))) return
  busy.value = true
  errorText.value = ''
  try {
    await api({ action: 'revoke', id: key.id })
    notice.value = tr('密钥已撤销', 'Key revoked')
    await load()
  } catch (err) {
    errorText.value = explainError(err, tr('撤销失败，请稍后再试', 'Couldn’t revoke the key. Try again later.'))
  } finally {
    busy.value = false
  }
}

const copyKey = async () => {
  try {
    await navigator.clipboard.writeText(createdKey.value)
    notice.value = tr('已复制', 'Copied')
  } catch {
    // The key stays on screen to copy by hand.
  }
}

onMounted(() => {
  void load()
})
</script>

<style scoped>
.key-text {
  word-break: break-all;
  user-select: all;
}
</style>
