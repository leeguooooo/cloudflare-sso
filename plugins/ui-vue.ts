import { defineComponent, h } from 'vue'
import {
  Alert as UiAlert,
  Badge as UiBadge,
  Button as LgButton,
  Card as UiCard,
  Checkbox as UiCheckbox,
  Input as UiInput,
  Logo as UiLogo,
  Select as UiSelect,
  TableShell as UiTableShell,
  Textarea as UiTextarea,
} from '@leeguoo/leeguoo-ui-vue'

const off = (value: unknown) => value === undefined || value === null || value === false

/**
 * The library Button computes its style and aria-disabled once, at setup: a button that starts
 * disabled keeps looking faded (and reads as disabled to assistive tech) after it is enabled.
 * Re-creating it when disabled/loading flips keeps the look in step with the state.
 * Fix belongs in @leeguoo/leeguoo-ui-vue; drop this wrapper once it is released there.
 */
const UiButton = defineComponent({
  name: 'UiButton',
  inheritAttrs: false,
  setup(_, { attrs, slots }) {
    return () => h(LgButton, { ...attrs, key: `${!off(attrs.disabled)}:${!off(attrs.loading)}` }, slots)
  },
})

export default defineNuxtPlugin((nuxtApp) => {
  const app = nuxtApp.vueApp

  app.component('UiAlert', UiAlert)
  app.component('UiBadge', UiBadge)
  app.component('UiButton', UiButton)
  app.component('UiCard', UiCard)
  app.component('UiCheckbox', UiCheckbox)
  app.component('UiInput', UiInput)
  app.component('UiLogo', UiLogo)
  app.component('UiSelect', UiSelect)
  app.component('UiTableShell', UiTableShell)
  app.component('UiTextarea', UiTextarea)
})
