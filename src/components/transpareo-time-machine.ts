/*
 * transpareo-time-machine - open-source DPP renderer
 * Copyright (C) 2026 Transpareo AG
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * <transpareo-time-machine>, public root element. The
 * one and only shadow boundary in the project: it
 * isolates the host page's CSS from our internals
 * while leaving inner components free to be plain
 * light-DOM elements styled by the bundled stylesheet.
 *
 * The host page embeds the element with a `src`
 * attribute pointing at a published DPP manifest URL:
 *
 *   <transpareo-time-machine
 *     src="https://cdn.example.com/<id>/dpp/<code>/dpp-manifest.json">
 *   </transpareo-time-machine>
 *
 * On connect, the element kicks off the host module's
 * fetch flow (manifest -> current snapshot + events
 * sidecar + EPCIS doc). The inner SPA tree only mounts
 * once `host.loadState === 'ready'`, so every child
 * component sees non-null data when its setup runs.
 *
 * Side-effect imports register every dpp-* sub-element
 * via customElements.define inside each module.
 */

import { BaseElement } from '@/reactive/element'
import { html } from '@/reactive/html'
import { effect } from '@/reactive/signals'
import {
  activeVersionNumber, isOnCurrent, resetBootState,
} from '@/state'
import * as host from '@/host'
import {
  i18n, hostLocaleOf, setHostLocale, warmLabels, resetLocalePick,
} from '@/i18n'
import { t } from '@/i18n/labels'
import {
  bootstrapVerify, bootstrapHash, awaitingLinkedEvent
} from '@/bootstrap'
import {
  armRevocationGuard, ensureEventsVerified, resetVerifyCaches,
} from '@/actions'
import { startRevokedRootsCheck } from '@/revoked-roots'
import { bootstrapShowTokens } from '@/show-filter'
import {
  bootstrapPrivateRowsFetch, resetPrivateState,
} from '@/private-properties'
import {
  openModal as openGenericModal,
  type ModalHandle,
  type ModalOpenOptions,
} from '@/components/dpp-modal'
import { config, initConfigFromElement } from '@/config'
import { installIcons } from '@/icons'
import { playHandover, travellerRect } from '@/handover'

import './dpp-brandbar'
import './dpp-staff-bar'
import './dpp-withdrawal'
import './dpp-hero'
import './dpp-timeline'
import './dpp-deck'
import './dpp-property-cards'
import './dpp-properties'
import './dpp-passport-level'
import './dpp-badge-lists'
import './dpp-manufacturer'
import './dpp-accordions'
import './dpp-downloads'
import './dpp-private-signin'
import './dpp-composition-donut'
import './dpp-compositions'
import './dpp-verification-modal'
import './dpp-event-modal'
import './dpp-library-modal'
import './dpp-modal'
import './dpp-lightbox'
import './dpp-footer'

import css from '@/styles/transpareo-time-machine.scss?inline'

// Identity of what the SPA is showing: the payload of the
// `transpareo-time-machine:state` event and the value of the
// element's `state` getter.
export interface TimeMachineStateDetail {
  readonly code: string
  readonly locale: string
  readonly version: number
  readonly currentVersion: number
  readonly manifestUrl: string
}

// One builder behind both the event and the getter so the
// two can never drift. Null before the manifest has loaded,
// when there is no identity to report.
function currentState(): TimeMachineStateDetail | null {
  const state = host.loadState()
  const m = host.manifest()

  // Null until the tree is up, which also waits for the
  // labels: a listener that queries the DOM on this event
  // must find the passport, not the boot shell.
  if (state !== 'ready' || !m || !i18n.labelsReady) return null
  return {
    code: m.code,
    locale: i18n.locale,
    version: activeVersionNumber(),
    currentVersion: m.currentVersion,
    manifestUrl: host.getManifestUrl() ?? '',
  }
}

// The element showing the page's passport. The passport, its
// verdicts and the config read off the element live in module
// state, which a second element would overwrite and reboot,
// so the first element to connect holds the page until it
// leaves it. Any other stays empty and says why.
let pageOwner: TranspareoTimeMachine | null = null

function claimPage(el: TranspareoTimeMachine): boolean {
  if (!pageOwner) {
    pageOwner = el
    return true
  }
  console.error(
    '[transpareo-time-machine] another element on this page '
    + 'already shows a passport, and the renderer shows one per '
    + 'page, so this element stays empty. Set `src` on that '
    + 'element to show another passport.'
  )
  return false
}

class TranspareoTimeMachine extends BaseElement {
  static get observedAttributes(): string[] {
    return ['src']
  }

  // Public modal API. Integrations (leadgen overlay,
  // recall banner) call this from a `:state` event
  // listener to open a modal styled with the same
  // chrome as the SPA's own modals. Returns a handle
  // for programmatic dismissal; the caller's onClose
  // also fires on Escape / click-outside / X button.
  // A second openModal call before the first is closed
  // dismisses the first (its onClose fires) and
  // replaces it; at most one generic modal is visible
  // at a time. Safe to call before <dpp-modal> has
  // mounted: the request is queued in the module
  // signal and renders as soon as the element
  // subscribes.
  openModal(opts: ModalOpenOptions): ModalHandle {
    return openGenericModal(opts)
  }

  // Public read of the same identity the `:state` event
  // carries. The event has no replay, so an integration
  // whose script attaches its listener after the first
  // dispatch would otherwise stay blind until the visitor
  // scrubs or switches locale. Null until the manifest has
  // loaded: read it once when attaching the listener, then
  // follow the event from there. An element that holds no
  // page shows no passport, so it reports none.
  get state(): TimeMachineStateDetail | null {
    return pageOwner === this ? currentState() : null
  }

  attributeChangedCallback(
    name: string, _old: string | null, value: string | null,
  ): void {
    // The initial src is booted by setup() once config is
    // applied; only react to later src changes here, on the
    // element that holds the page. A removed or empty `src`
    // boots none, as setup() does for one the element lacks.
    if (pageOwner !== this || config.verifier) return
    if (name === 'src' && this.isConnected) this.boot(value)
  }

  // Every boot runs through here: the first, a later `src`, a
  // reconnect, and an element taking over the page from one
  // that left. Every per-boot cache is cleared first so the
  // previous DPP's verdicts, rows, and gesture state can't
  // bleed into the new one; bootFrom clears the host-side
  // artefact caches and bumps the boot epoch that in-flight
  // async work checks before writing. Without a `src` the
  // page is left empty, as it loads.
  private boot(src: string | null): void {
    resetBootState()
    resetVerifyCaches()
    resetPrivateState()
    void host.bootFrom(src)
  }

  protected setup(root: ShadowRoot): void {
    // Before any attribute is read: the config is shared, and
    // a second element would rewrite the first one's.
    if (!claimPage(this)) return

    // Read host config off this element's attributes before
    // anything below reads it (installIcons, verifier mode,
    // the mounted subtree). It replaces the config of an
    // element that held the page before.
    initConfigFromElement(this)

    // The revocation check needs the pins just read, and both
    // deliveries mount through here: the embed bundle loads no
    // other boot module. Arm the guard first, so a verdict
    // reached before the list lands is re-judged when it does.
    // The guard latches; the check runs again for every
    // element that takes the page, on that element's pins.
    armRevocationGuard()
    startRevokedRootsCheck()

    // Back and forward re-read `?show=` from here for the same
    // reason. Latched like the guard.
    bootstrapShowTokens()

    // The embedding page can pin the locale via `locale` (or
    // the older `lang`); the i18n bootstrap then prefers it
    // over the browser auto-detect once the snapshot's
    // locales are known. The pick is made afresh for every
    // element that takes the page.
    setHostLocale(hostLocaleOf(this))
    resetLocalePick()
    void warmLabels()

    this.addStyle(css)
    this.markPattern()

    // Functional icons ship inline; the decorative content
    // sprite is fetched when configured. Both inject into
    // this shadow root so bare `#id` <use> refs resolve.
    installIcons(root, this)

    // Dedicated container for the dynamic content so the
    // <style> element stays put when we swap from the
    // loading shell to the mounted SPA tree.
    const container = document.createElement('div')
    container.className = 'tm-content'
    root.appendChild(container)

    // Declare the language we actually settled on, so a
    // screen reader speaks the passport with the right
    // phonemes even where the surrounding document says
    // otherwise: the host resolves its `lang` against the
    // site's languages, we resolve against the passport's,
    // and a stored pick only we can see outranks both.
    //
    // On this container rather than on the element or the
    // document. The document belongs to the embedding page
    // and relabelling it would silently retag content the
    // widget does not own. The element is read back by
    // hostLocaleOf, which falls through to `lang`, so
    // writing there would feed our own answer in as if the
    // page had instructed it. A shadow-internal node is
    // visible to neither, and HTML carries the language
    // down to everything we render.
    this.effect(() => {
      container.lang = i18n.locale
    })

    // A verifier shows no passport, and neither does an
    // element without `src`. Either boots none, which also
    // drops whatever the element before it booted.
    this.boot(config.verifier ? null : this.getAttribute('src'))

    // Standalone verifier-mode. A verifier shell page
    // serves no `src` and sets the `verifier` attribute,
    // so there is no manifest to fetch. We mount
    // the <dpp-verifier> widget inline instead, propagating
    // the same pinned platform keys the chip would use
    // (no issuer pin: the widget verifies foreign DPPs).
    //
    // The widget's code loads here, on demand. A passport page
    // never mounts it, and the platform's verifier page loads
    // the standalone `dpp-verifier` entry instead, so every
    // passport visitor would otherwise download it for
    // nothing. The element upgrades once its module is in.
    if (config.verifier) {
      void import('./dpp-verifier')
      const widget = document.createElement('dpp-verifier')
      if (config.pinnedPlatformKeys?.length) {
        widget.setAttribute(
          'pinned-platform-key', config.pinnedPlatformKeys.join(' '),
        )
      }

      // The locale travels too: the widget resolves its own
      // markup and overwrites the host locale set above, so
      // without this the attribute on this element would come
      // to nothing in verifier mode. It is handed the value
      // already resolved, since `inherit` reads the page
      // around the element and this widget sits inside a
      // shadow root, where it can see none of it. 'auto' says
      // "detect" for an element that named no locale.
      widget.setAttribute('locale', hostLocaleOf(this) ?? 'auto')

      container.appendChild(widget)
      return
    }

    // Integrator hint, not a visitor-facing signal: an
    // unpinned embed's chip proves internal consistency of
    // the fetched artefacts, not their origin. One console
    // line so the developer wiring the embed learns that
    // where they look (see the README's trust section).
    if (!config.pinnedPlatformKeys?.length) {
      // Deliberate info-level integrator hint; warn would
      // overstate it.
      // eslint-disable-next-line no-console
      console.info(
        '[transpareo-time-machine] no pinned-platform-key '
        + 'configured: the verification verdict is advisory '
        + '(internal consistency, not origin). See the README '
        + 'on pinning.',
      )
    }

    // The inner SPA tree is mounted reactively so it
    // only renders once the host has data. Before that
    // (and again while a later `src` reboots) the element
    // shows a minimal "verifying" surface that the
    // issuer's stylesheet can theme. Every transition
    // into 'ready' mounts a fresh tree; the previous
    // tree's bindings are disposed first so they stop
    // writing to detached nodes. The first mount also
    // waits for the picked locale's labels, so the page
    // opens in the visitor's language rather than in the
    // English fallback that would then swap out. A link
    // into one event also waits for the feed's verdict (see
    // bootstrap.awaitingLinkedEvent), so it opens on that
    // event.
    this.effect(() => {
      const state = host.loadState()
      if (state === 'ready' && i18n.labelsReady && !awaitingLinkedEvent()) {
        // Measured while the host's first frame is still on
        // screen, and handed to the travel below once the
        // card has been laid out. See handover.ts for why
        // the two layouts are measured rather than matched.
        const from = travellerRect(this)
        const keep = focusKeyIn(root)

        this.markPattern()
        this.dropTree()
        container.replaceChildren()
        this.mountReady(container)
        if (keep) refocus(root, keep)
        if (from) playHandover(this, from)
      } else {
        container.replaceChildren(
          buildLoadingShell(state),
        )
      }
    })

    // Public state event for integrations that slot
    // content above <dpp-compositions>. Fires once on
    // first 'ready', then again on every timeline step,
    // locale switch, and manifest change: the derivations
    // it reads invalidate per step, so two steps landing
    // on the same version dispatch the same detail twice.
    // Consumers listen on this element directly; the event
    // does not bubble. The detail is intentionally small
    // (no snapshot content) so marketing / overlay JS reads
    // the DPP identity and either fetches its own per-DPP
    // config or decides not to render.
    this.effect(() => {
      const detail = currentState()
      if (!detail) return
      this.dispatchEvent(
        new CustomEvent('transpareo-time-machine:state', { detail }),
      )
    })
  }

  // Bindings of the currently-mounted SPA tree, kept apart
  // from the element-lifetime disposers so a reboot can
  // drop just the tree's effects and mount a fresh one.
  private treeDisposers: Array<() => void> = []

  private registerTreeEffect = (
    fn: () => void | (() => void),
  ): void => {
    this.treeDisposers.push(effect(fn))
  }

  private dropTree(): void {
    for (const d of this.treeDisposers) {
      try { d() } catch (_) { /* noop */ }
    }
    this.treeDisposers.length = 0
  }

  // The stylesheet draws the workspace's background pattern
  // only on a host marked here, since a tile of `none` would
  // leave the layer unmasked and paint it solid. Read again
  // on every mount, for a branding stylesheet that arrived
  // after the element connected.
  private markPattern(): void {
    const tile = getComputedStyle(this)
      .getPropertyValue('--background-pattern')
      .trim()
    this.toggleAttribute('data-pattern', tile !== '' && tile !== 'none')
  }

  // Leaving the page frees it: an element connected after
  // this one boots, and this one claims it again if it comes
  // back first (a move within the page disconnects it too).
  disconnectedCallback(): void {
    if (pageOwner === this) pageOwner = null
    this.dropTree()
    super.disconnectedCallback()
  }

  private mountReady(container: HTMLElement): void {
    bootstrapVerify()
    bootstrapHash()
    bootstrapPrivateRowsFetch()
    ensureEventsVerified()
    const tpl = html`
      <main class=${() => `stage${isOnCurrent() ? '' : ' scrubbing'}`}>
        <dpp-timeline></dpp-timeline>
        <dpp-deck>
          <article class="card">
            <dpp-brandbar></dpp-brandbar>
            <dpp-staff-bar></dpp-staff-bar>
            <dpp-withdrawal></dpp-withdrawal>
            <dpp-walkup></dpp-walkup>
            <div class="card-content">
              <dpp-hero></dpp-hero>
              <dpp-unit-passports></dpp-unit-passports>
              <slot name="additional" ?hidden=${() => !isOnCurrent()}></slot>
              <dpp-compositions></dpp-compositions>
              <dpp-property-cards></dpp-property-cards>
              <dpp-properties></dpp-properties>
              <dpp-badge-lists></dpp-badge-lists>
              <dpp-accordions></dpp-accordions>
              <dpp-downloads></dpp-downloads>
              <dpp-private-signin></dpp-private-signin>
              <dpp-manufacturer></dpp-manufacturer>
            </div>
          </article>
        </dpp-deck>
        <dpp-footer></dpp-footer>
        <dpp-verification-modal></dpp-verification-modal>
        <dpp-event-modal></dpp-event-modal>
        <dpp-library-modal></dpp-library-modal>
        <dpp-modal></dpp-modal>
        <dpp-lightbox></dpp-lightbox>
      </main>
    `
    tpl.mount(container, this.registerTreeEffect)
  }
}

// A remount replaces every node, so the control a visitor
// was on is gone with it. One that marks itself with
// `data-keep-focus` gets focus back in the new tree: the
// language picker, whose pick is what remounts the tree.
function focusKeyIn(root: ShadowRoot): string | null {
  const active = root.activeElement as HTMLElement | null
  return active?.dataset.keepFocus ?? null
}

function refocus(root: ShadowRoot, key: string): void {
  const sel = `[data-keep-focus="${CSS.escape(key)}"]`
  root.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true })
}

// Pre-mount surface. For loading/idle we render a
// <slot>, which exposes the host-page's light-DOM
// fallback (the boot spinner) through the shadow
// boundary. The light-DOM spinner is the SAME element
// that was visible before the custom element upgraded,
// so there's no visual swap as JS takes over. For
// error we render text inside the shell.
function buildLoadingShell(state: host.LoadState): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = `boot-shell boot-shell-${state}`
  if (state === 'retired') {
    const heading = document.createElement('p')
    heading.className = 'boot-shell-heading'
    heading.textContent = t(i18n.labels, 'boot.retired')
    const detail = document.createElement('p')
    detail.className = 'boot-shell-detail'
    detail.textContent = t(i18n.labels, 'boot.retiredDetail')
    wrap.append(heading, detail)
  } else if (state === 'error') {
    // One localised sentence, whatever went wrong. What
    // went wrong is a fetch rejection, an HTTP status or a
    // parser's complaint, all of them written in English by
    // something that was not asked to address a visitor -
    // and none of them anything the person holding the
    // product can act on. host.ts logs the detail, which is
    // where whoever can act on it will look.
    wrap.textContent = t(i18n.labels, 'boot.loadErrorGeneric')
  } else {
    wrap.appendChild(document.createElement('slot'))
  }
  return wrap
}

customElements.define('transpareo-time-machine', TranspareoTimeMachine)
