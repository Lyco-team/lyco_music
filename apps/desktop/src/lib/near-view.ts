import type { ObjectDirective } from 'vue'

// One observer also handles cards clipped by a horizontal carousel.
const pending = new WeakMap<Element, () => void>()
let observer: IntersectionObserver | undefined
function observe(el: Element, run: () => void) {
  if (typeof IntersectionObserver === 'undefined') { run(); return }
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      observer?.unobserve(entry.target)
      const callback = pending.get(entry.target)
      pending.delete(entry.target)
      callback?.()
    }
  }, { rootMargin: '100px 0px' })
  pending.set(el, run)
  observer.observe(el)
}
export const vNear: ObjectDirective<Element, () => void> = {
  mounted(el, binding) { observe(el, binding.value) },
  updated(el, binding) { if (pending.has(el)) pending.set(el, binding.value) },
  unmounted(el) { observer?.unobserve(el); pending.delete(el) },
}
