<template>
  <div class="keys-page">
    <div class="page-header">
      <div class="header-text">
        <h2>API keys</h2>
        <p>
          Every key of the app: personal keys (act as their owner, never beyond the owner's current permissions) and service keys
          (no owner, exactly the permissions granted here). Apps verify keys with <code>POST /api/keys/introspect</code>.
        </p>
      </div>
      <div class="header-controls">
        <AdminTenantPicker v-model="tenantId" class="control" @change="load" />
      </div>
    </div>

    <UiAlert v-if="error" variant="danger" :message="error" />
    <UiAlert v-if="message" variant="success" :message="message" />

    <UiCard v-if="createdKey" class="secret-card">
      <p class="font-medium">Service key — copy it now, it is not shown again:</p>
      <code class="secret">{{ createdKey }}</code>
      <UiButton variant="ghost" size="sm" @click="createdKey = ''">Done</UiButton>
    </UiCard>

    <UiCard>
      <template #header><h3>Create a service key</h3></template>
      <form class="create-form" @submit.prevent="create">
        <UiInput v-model="form.name" label="Name" placeholder="CI uploader" class="name-input" required />
        <label class="field">
          <span class="text-xs muted">App (optional)</span>
          <select v-model="form.clientId">
            <option value="">Any app of this tenant</option>
            <option v-for="client in clients" :key="client.client_id" :value="client.client_id">{{ client.name }} ({{ client.client_id }})</option>
          </select>
        </label>
        <label class="field">
          <span class="text-xs muted">Expires</span>
          <select v-model="form.days">
            <option value="">Never</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
            <option value="365">1 year</option>
          </select>
        </label>
        <UiButton type="submit" :disabled="busy || !form.name.trim() || !form.scopes.length">Create</UiButton>
      </form>
      <div class="perms">
        <UiCheckbox v-for="perm in permissions" :key="perm" :label="perm" :model-value="form.scopes.includes(perm)" @update:model-value="toggle(perm, $event)" />
        <span v-if="!permissions.length" class="muted text-xs">This tenant defines no permissions yet (Access control).</span>
      </div>
    </UiCard>

    <UiCard>
      <UiTableShell :columns="columns" :rows="rows" :empty-text="loading ? 'Loading…' : 'No keys yet for this tenant.'">
        <template #cell="{ row, column }">
          <template v-if="column.key === 'name'">
            <div class="font-medium">{{ row.name }}</div>
            <div class="mono text-xs muted">{{ row.prefix }}_…</div>
          </template>
          <template v-else-if="column.key === 'kind'">
            <UiBadge variant="neutral" :label="String(row.kind)" />
            <div class="text-xs muted">{{ row.owner_email || '' }}</div>
          </template>
          <template v-else-if="column.key === 'scopes'">
            <span class="mono text-xs">{{ (row.scopes as string[]).join(' ') }}</span>
            <div v-if="row.client_id" class="text-xs muted">only {{ row.client_id }}</div>
          </template>
          <template v-else-if="column.key === 'status'">
            <UiBadge :variant="row.status === 'active' ? 'success' : 'neutral'" :label="String(row.status)" />
            <div v-if="row.expires_at" class="text-xs muted">expires {{ formatAdminTime(row.expires_at as number) }}</div>
          </template>
          <template v-else-if="column.key === 'last_used_at'">
            <span class="text-xs">{{ row.last_used_at ? formatAdminTime(row.last_used_at as number) : 'never' }}</span>
          </template>
          <template v-else-if="column.key === 'created_at'">
            <span class="text-xs">{{ formatAdminTime(row.created_at as number) }}</span>
          </template>
          <template v-else-if="column.key === 'actions'">
            <UiButton v-if="row.status === 'active'" variant="ghost" size="sm" class="bad" :disabled="busy" @click="revoke(row)">Revoke</UiButton>
          </template>
        </template>
      </UiTableShell>
    </UiCard>
  </div>
</template>

<script setup lang="ts">
type ApiKey = Record<string, unknown> & { id: string; name: string; status: string }

const { get, post, errorText } = useAdminApi()
const tenantId = ref('')
const keys = ref<ApiKey[]>([])
const permissions = ref<string[]>([])
const clients = ref<Array<{ client_id: string; name: string }>>([])
const createdKey = ref('')
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const message = ref('')
const form = reactive({ name: '', clientId: '', days: '', scopes: [] as string[] })

const columns = [
  { key: 'name', label: 'Key' },
  { key: 'kind', label: 'Kind / owner' },
  { key: 'scopes', label: 'Scopes' },
  { key: 'status', label: 'Status' },
  { key: 'last_used_at', label: 'Last used (±1 h)' },
  { key: 'created_at', label: 'Created' },
  { key: 'actions', label: '' },
]
const rows = computed(() => keys.value as Record<string, unknown>[])

const toggle = (perm: string, on: boolean) => {
  form.scopes = on ? [...new Set([...form.scopes, perm])] : form.scopes.filter((p) => p !== perm)
}

const load = async () => {
  if (!tenantId.value) return
  loading.value = true
  error.value = ''
  try {
    const data = await get<{ keys: ApiKey[]; permissions: string[]; clients: Array<{ client_id: string; name: string }> }>('/admin/api-keys', { tenant_id: tenantId.value })
    keys.value = data.keys
    permissions.value = data.permissions
    clients.value = data.clients
    form.scopes = form.scopes.filter((s) => data.permissions.includes(s))
  } catch (err) {
    error.value = errorText(err, 'Failed to load API keys')
  } finally {
    loading.value = false
  }
}

const run = async <T>(body: Record<string, unknown>, done: string) => {
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    const data = await post<T>('/admin/api-keys', { tenant_id: tenantId.value, ...body })
    message.value = done
    await load()
    return data
  } catch (err) {
    error.value = errorText(err, 'Action failed')
    return null
  } finally {
    busy.value = false
  }
}

const create = async () => {
  const data = await run<{ key: string }>(
    {
      action: 'create',
      name: form.name.trim(),
      scopes: form.scopes,
      client_id: form.clientId || undefined,
      expires_in_days: form.days ? Number(form.days) : undefined,
    },
    'Key created',
  )
  if (data) {
    createdKey.value = data.key
    Object.assign(form, { name: '', clientId: '', days: '', scopes: [] })
  }
}

// The tenant picker sets tenantId before this runs (its onMounted fires first).
onMounted(() => {
  void load()
})

const revoke = async (row: Record<string, unknown>) => {
  if (!window.confirm(`Revoke "${row.name}"? Anything using it stops working right away.`)) return
  await run({ action: 'revoke', id: row.id }, 'Key revoked')
}
</script>

<style scoped>
.keys-page {
  display: flex;
  flex-direction: column;
  gap: 24px;
}
.page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 16px;
}
.header-text h2 {
  font-size: 1.375rem;
  font-weight: 400;
  color: #1f1f1f;
  margin-bottom: 4px;
}
.header-text p {
  color: #5f6368;
  font-size: 0.875rem;
  max-width: 640px;
}
.control {
  width: 240px;
}
h3 {
  font-size: 1.125rem;
  font-weight: 500;
  margin: 0;
  color: #1f1f1f;
}
.create-form {
  display: flex;
  gap: 12px;
  align-items: flex-end;
  flex-wrap: wrap;
}
.name-input {
  flex: 1;
  min-width: 220px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.field select {
  height: 36px;
  border: 1px solid #dadce0;
  border-radius: 8px;
  padding: 0 8px;
}
.perms {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  margin-top: 12px;
}
.secret-card .secret {
  display: block;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.9375rem;
  margin: 8px 0;
  word-break: break-all;
}
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
.font-medium { font-weight: 500; }
.text-xs { font-size: 0.75rem; }
.muted { color: #5f6368; }
.bad { color: #d93025; }
@media (max-width: 900px) {
  .control {
    width: 100%;
  }
}
</style>
