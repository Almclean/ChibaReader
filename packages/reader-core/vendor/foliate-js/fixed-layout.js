const parseViewport = str => str
    ?.split(/[,;\s]/) // NOTE: technically, only the comma is valid
    ?.filter(x => x)
    ?.map(x => x.split('=').map(x => x.trim()))

const getViewport = (doc, viewport) => {
    // use `viewBox` for SVG
    if (doc.documentElement.localName === 'svg') {
        const [, , width, height] = doc.documentElement
            .getAttribute('viewBox')?.split(/\s/) ?? []
        return { width, height }
    }

    // get `viewport` `meta` element
    const meta = parseViewport(doc.querySelector('meta[name="viewport"]')
        ?.getAttribute('content'))
    if (meta) return Object.fromEntries(meta)

    // fallback to book's viewport
    if (typeof viewport === 'string') return parseViewport(viewport)
    if (viewport?.width && viewport.height) return viewport

    // if no viewport (possibly with image directly in spine), get image size
    const img = doc.querySelector('img')
    if (img) return { width: img.naturalWidth, height: img.naturalHeight }

    // just show *something*, i guess...
    console.warn(new Error('Missing viewport properties'))
    return { width: 1000, height: 2000 }
}

export class FixedLayout extends HTMLElement {
    static observedAttributes = ['zoom', 'spread', 'flow']
    #root = this.attachShadow({ mode: 'closed' })
    #observer = new ResizeObserver(() => this.#onResize())
    #sheet = new CSSStyleSheet()
    #spreads = []
    #index = -1
    defaultViewport
    spread
    #spreadAttr = null
    #flow = 'paginated'
    #portrait = false
    #left
    #right
    #center
    #side
    #zoom = 'fit-page'
    // Continuous vertical scroll state (ChibaReader PDF support).
    #scrolledIndex = 0
    #scrolledSlots = []
    #io = null
    #renderEpoch = 0
    constructor() {
        super()
        this.#root.adoptedStyleSheets = [this.#sheet]
        this.#applyHostStyle()
        this.#observer.observe(this)
    }
    get #scrolled() {
        return this.#flow === 'scrolled'
    }
    #applyHostStyle() {
        if (this.#scrolled) {
            this.#sheet.replaceSync(`:host {
                width: 100%;
                height: 100%;
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 12px;
                padding: 12px 0;
                box-sizing: border-box;
                overflow: auto;
            }`)
        } else {
            this.#sheet.replaceSync(`:host {
                width: 100%;
                height: 100%;
                display: flex;
                justify-content: center;
                align-items: center;
                overflow: auto;
            }`)
        }
    }
    attributeChangedCallback(name, oldVal, value) {
        if (oldVal === value) return
        switch (name) {
            case 'zoom':
                this.#zoom = value !== 'fit-width' && value !== 'fit-page'
                    ? (parseFloat(value) || 'fit-page') : value
                if (this.#scrolled) this.#renderScrolled()
                else this.#render()
                break
            case 'spread':
                this.#spreadAttr = value
                if (this.book) {
                    const cur = this.index
                    this.#rebuildSpreads()
                    if (!this.#scrolled && cur >= 0) {
                        this.#index = -1
                        void this.goTo({ index: cur })
                    }
                }
                break
            case 'flow':
                this.#flow = value === 'scrolled' ? 'scrolled' : 'paginated'
                this.#applyHostStyle()
                if (this.book) {
                    const cur = this.index >= 0 ? this.index : 0
                    if (this.#scrolled) void this.#enterScrolled(cur)
                    else {
                        this.#teardownScrolled()
                        this.#index = -1
                        void this.goTo({ index: cur })
                    }
                }
                break
        }
    }
    #onResize() {
        if (this.#scrolled) this.#renderScrolled()
        else this.#render()
    }
    setStyles(styles) {
        // Style adjustments for PDFs are applied via ::part(filter) on foliate-view.
        void styles
    }
    async #createFrame({ index, src: srcOption }) {
        const srcOptionIsString = typeof srcOption === 'string'
        const src = srcOptionIsString ? srcOption : srcOption?.src
        const onZoom = srcOptionIsString ? null : srcOption?.onZoom
        const element = document.createElement('div')
        element.setAttribute('dir', 'ltr')
        element.style.position = 'relative'
        const iframe = document.createElement('iframe')
        element.append(iframe)
        Object.assign(iframe.style, {
            border: '0',
            display: 'none',
            overflow: 'hidden',
        })
        // `allow-scripts` is needed for events because of WebKit bug
        // https://bugs.webkit.org/show_bug.cgi?id=218086
        iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts')
        iframe.setAttribute('scrolling', 'no')
        iframe.setAttribute('part', 'filter')
        this.#root.append(element)
        if (!src) return { index, blank: true, element, iframe, overlayer: null }
        return new Promise(resolve => {
            iframe.addEventListener('load', () => {
                const doc = iframe.contentDocument
                const entry = {
                    index,
                    element,
                    iframe,
                    width: 1000,
                    height: 1400,
                    onZoom,
                    overlayer: null,
                }
                this.dispatchEvent(new CustomEvent('load', { detail: { doc, index } }))
                this.dispatchEvent(new CustomEvent('create-overlayer', {
                    detail: {
                        doc,
                        index,
                        attach: overlayer => {
                            entry.overlayer = overlayer
                            Object.assign(overlayer.element.style, {
                                position: 'absolute',
                                top: '0',
                                left: '0',
                                width: '100%',
                                height: '100%',
                                pointerEvents: 'none',
                            })
                            element.append(overlayer.element)
                        },
                    },
                }))
                const { width, height } = getViewport(doc, this.defaultViewport)
                entry.width = parseFloat(width) || 1000
                entry.height = parseFloat(height) || 1400
                resolve(entry)
            }, { once: true })
            iframe.src = src
        })
    }
    #mountOverlayInSlot(slot, entry) {
        if (!slot.contains(entry.element)) {
            slot.replaceChildren(entry.element)
        }
    }
    #transformFrame(frame, scale, blankWidth, blankHeight) {
        const { element, iframe, width, height, blank, onZoom, overlayer } = frame
        if (!iframe) return
        if (onZoom) onZoom({ doc: iframe.contentDocument, scale })
        const iframeScale = onZoom ? scale : 1
        Object.assign(iframe.style, {
            width: `${width * iframeScale}px`,
            height: `${height * iframeScale}px`,
            transform: onZoom ? 'none' : `scale(${scale})`,
            transformOrigin: 'top left',
            display: blank ? 'none' : 'block',
        })
        Object.assign(element.style, {
            width: `${(width ?? blankWidth) * scale}px`,
            height: `${(height ?? blankHeight) * scale}px`,
            overflow: 'hidden',
            display: 'block',
            flexShrink: '0',
            marginBlock: this.#scrolled ? '0' : 'auto',
        })
        if (overlayer) {
            if (onZoom) {
                overlayer.element.style.transform = 'none'
                overlayer.element.style.width = '100%'
                overlayer.element.style.height = '100%'
            } else {
                overlayer.element.style.transform = `scale(${scale})`
                overlayer.element.style.transformOrigin = 'top left'
                overlayer.element.style.width = `${width ?? blankWidth}px`
                overlayer.element.style.height = `${height ?? blankHeight}px`
            }
            overlayer.redraw()
        }
    }
    #render(side = this.#side) {
        if (!side || this.#scrolled) return
        const left = this.#left ?? {}
        const right = this.#center ?? this.#right ?? {}
        const target = side === 'left' ? left : right
        const { width, height } = this.getBoundingClientRect()
        if (!width || !height) return
        const effectiveSpread = this.#spreadAttr ?? this.spread
        const portrait = effectiveSpread !== 'both' && effectiveSpread !== 'portrait'
            && height > width
        this.#portrait = portrait
        const blankWidth = left.width ?? right.width ?? 0
        const blankHeight = left.height ?? right.height ?? 0

        const scale = typeof this.#zoom === 'number' && !isNaN(this.#zoom)
            ? this.#zoom
            : (this.#zoom === 'fit-width'
                ? (portrait || this.#center
                    ? width / (target.width ?? blankWidth)
                    : width / ((left.width ?? blankWidth) + (right.width ?? blankWidth)))
                : (portrait || this.#center
                    ? Math.min(
                        width / (target.width ?? blankWidth),
                        height / (target.height ?? blankHeight))
                    : Math.min(
                        width / ((left.width ?? blankWidth) + (right.width ?? blankWidth)),
                        height / Math.max(
                            left.height ?? blankHeight,
                            right.height ?? blankHeight)))
            ) || 1

        if (this.#center) {
            this.#transformFrame(this.#center, scale, blankWidth, blankHeight)
        } else {
            this.#transformFrame(left, scale, blankWidth, blankHeight)
            this.#transformFrame(right, scale, blankWidth, blankHeight)
            if (portrait) {
                if (left.element && left !== target) left.element.style.display = 'none'
                if (right.element && right !== target) right.element.style.display = 'none'
            }
        }
    }
    async #showSpread({ left, right, center, side }) {
        const epoch = ++this.#renderEpoch
        this.#root.replaceChildren()
        this.#left = null
        this.#right = null
        this.#center = null
        if (center) {
            const c = await this.#createFrame(center)
            if (epoch !== this.#renderEpoch) return
            this.#center = c
            this.#side = 'center'
            this.#render()
        } else {
            const l = await this.#createFrame(left)
            const r = await this.#createFrame(right)
            if (epoch !== this.#renderEpoch) return
            this.#left = l
            this.#right = r
            this.#side = this.#left.blank ? 'right'
                : this.#right.blank ? 'left' : side
            this.#render()
        }
    }
    #goLeft() {
        if (this.#center || this.#left?.blank) return
        if (this.#portrait && this.#left?.element?.style?.display === 'none') {
            this.#side = 'left'
            this.#render()
            this.#reportLocation('page')
            return true
        }
    }
    #goRight() {
        if (this.#center || this.#right?.blank) return
        if (this.#portrait && this.#right?.element?.style?.display === 'none') {
            this.#side = 'right'
            this.#render()
            this.#reportLocation('page')
            return true
        }
    }
    #rebuildSpreads() {
        const { book } = this
        if (!book) return
        const { rendition } = book
        this.spread = rendition?.spread
        this.defaultViewport = rendition?.viewport
        const effectiveSpread = this.#spreadAttr ?? rendition?.spread

        const rtl = book.dir === 'rtl'
        const ltr = !rtl
        this.rtl = rtl

        if (effectiveSpread === 'none')
            this.#spreads = book.sections.map(section => ({ center: section }))
        else this.#spreads = book.sections.reduce((arr, section, i) => {
            const last = arr[arr.length - 1]
            const { pageSpread } = section
            const newSpread = () => {
                const spread = {}
                arr.push(spread)
                return spread
            }
            if (pageSpread === 'center') {
                const spread = last.left || last.right ? newSpread() : last
                spread.center = section
            }
            else if (pageSpread === 'left') {
                const spread = last.center || last.left || ltr && i ? newSpread() : last
                spread.left = section
            }
            else if (pageSpread === 'right') {
                const spread = last.center || last.right || rtl && i ? newSpread() : last
                spread.right = section
            }
            else if (ltr) {
                if (last.center || last.right) newSpread().left = section
                else if (last.left || !i) last.right = section
                else last.left = section
            }
            else {
                if (last.center || last.left) newSpread().right = section
                else if (last.right || !i) last.left = section
                else last.right = section
            }
            return arr
        }, [{}])
    }
    open(book) {
        this.book = book
        this.#rebuildSpreads()
    }
    // Continuous vertical scroll -------------------------------------------------------------
    #scrolledScale(pageWidth, pageHeight) {
        const { width, height } = this.getBoundingClientRect()
        const availW = Math.max(100, (width || 800) - 24)
        const availH = Math.max(100, (height || 600) - 24)
        if (typeof this.#zoom === 'number' && !isNaN(this.#zoom)) return this.#zoom
        if (this.#zoom === 'fit-width') return availW / pageWidth
        return Math.min(availW / pageWidth, availH / pageHeight)
    }
    async #loadScrolledPage(slotState) {
        if (slotState.loading || slotState.frame) return
        slotState.loading = true
        const section = this.book.sections[slotState.index]
        try {
            const src = await section?.load?.()
            if (!this.#scrolled || !slotState.visible) {
                slotState.loading = false
                return
            }
            const frame = await this.#createFrame({ index: slotState.index, src })
            slotState.frame = frame
            slotState.width = frame.width
            slotState.height = frame.height
            this.#mountOverlayInSlot(slotState.slot, frame)
            const scale = this.#scrolledScale(slotState.width, slotState.height)
            Object.assign(slotState.slot.style, {
                width: `${slotState.width * scale}px`,
                height: `${slotState.height * scale}px`,
            })
            this.#transformFrame(frame, scale, frame.width, frame.height)
        } finally {
            slotState.loading = false
        }
    }
    #unloadScrolledPage(slotState) {
        if (!slotState.frame) return
        slotState.frame.element.remove()
        slotState.frame = null
        this.book.sections[slotState.index]?.unload?.()
    }
    #renderScrolled() {
        if (!this.#scrolled) return
        for (const s of this.#scrolledSlots) {
            const scale = this.#scrolledScale(s.width, s.height)
            Object.assign(s.slot.style, {
                width: `${s.width * scale}px`,
                height: `${s.height * scale}px`,
            })
            if (s.frame) this.#transformFrame(s.frame, scale, s.width, s.height)
        }
    }
    #teardownScrolled() {
        this.#io?.disconnect()
        this.#io = null
        for (const s of this.#scrolledSlots) {
            if (s.frame) this.book?.sections[s.index]?.unload?.()
        }
        this.#scrolledSlots = []
        this.#root.replaceChildren()
    }
    async #enterScrolled(targetIndex = 0) {
        this.#teardownScrolled()
        this.#left = null
        this.#right = null
        this.#center = null
        const count = this.book.sections.length
        const vp = this.defaultViewport ?? { width: 612, height: 792 }
        const defW = parseFloat(vp.width) || 612
        const defH = parseFloat(vp.height) || 792

        this.#io = new IntersectionObserver(entries => {
            if (!this.#scrolled) return
            for (const entry of entries) {
                const idx = Number(entry.target.dataset.index)
                const s = this.#scrolledSlots[idx]
                if (!s) continue
                s.visible = entry.isIntersecting
                if (entry.isIntersecting) void this.#loadScrolledPage(s)
                else if (Math.abs(idx - this.#scrolledIndex) > 4) this.#unloadScrolledPage(s)
            }
            const hostTop = this.getBoundingClientRect().top
            let best = this.#scrolledIndex
            let bestDist = Infinity
            for (const s of this.#scrolledSlots) {
                if (!s.visible) continue
                const d = Math.abs(s.slot.getBoundingClientRect().top - hostTop)
                if (d < bestDist) {
                    bestDist = d
                    best = s.index
                }
            }
            if (best !== this.#scrolledIndex) {
                this.#scrolledIndex = best
                this.#reportLocation('scroll')
            }
        }, { root: this, rootMargin: '900px 0px' })

        for (let i = 0; i < count; i++) {
            const slot = document.createElement('div')
            slot.dataset.index = String(i)
            slot.style.flexShrink = '0'
            slot.style.position = 'relative'
            const scale = this.#scrolledScale(defW, defH)
            slot.style.width = `${defW * scale}px`
            slot.style.height = `${defH * scale}px`
            this.#root.append(slot)
            const state = { index: i, slot, width: defW, height: defH, frame: null, visible: false, loading: false }
            this.#scrolledSlots.push(state)
            this.#io.observe(slot)
        }
        const target = this.#scrolledSlots[Math.max(0, Math.min(count - 1, targetIndex))]
        if (target) {
            this.#scrolledIndex = target.index
            target.slot.scrollIntoView({ block: 'start' })
            target.visible = true
            await this.#loadScrolledPage(target)
        }
        this.#reportLocation('page')
    }
    get index() {
        if (this.#scrolled) return this.#scrolledIndex
        const spread = this.#spreads[this.#index]
        if (!spread) return -1
        const section = spread.center ?? (this.#side === 'left'
            ? spread.left ?? spread.right : spread.right ?? spread.left)
        return this.book?.sections.indexOf(section) ?? -1
    }
    #reportLocation(reason) {
        this.dispatchEvent(new CustomEvent('relocate', { detail:
            { reason, range: null, index: this.index, fraction: 0, size: 1 } }))
    }
    getSpreadOf(section) {
        const spreads = this.#spreads
        for (let index = 0; index < spreads.length; index++) {
            const { left, right, center } = spreads[index]
            if (left === section) return { index, side: 'left' }
            if (right === section) return { index, side: 'right' }
            if (center === section) return { index, side: 'center' }
        }
    }
    async goToSpread(index, side, reason) {
        if (index < 0 || index > this.#spreads.length - 1) return
        if (index === this.#index) {
            this.#render(side)
            return
        }
        this.#index = index
        const spread = this.#spreads[index]
        if (spread.center) {
            const index = this.book.sections.indexOf(spread.center)
            const src = await spread.center?.load?.()
            await this.#showSpread({ center: { index, src } })
        } else {
            const indexL = this.book.sections.indexOf(spread.left)
            const indexR = this.book.sections.indexOf(spread.right)
            const srcL = await spread.left?.load?.()
            const srcR = await spread.right?.load?.()
            const left = { index: indexL, src: srcL }
            const right = { index: indexR, src: srcR }
            await this.#showSpread({ left, right, side })
        }
        this.#reportLocation(reason)
    }
    async select(target) {
        await this.goTo(target)
    }
    async goTo(target) {
        const { book } = this
        const resolved = await target
        const section = book.sections[resolved.index]
        if (!section) return
        if (this.#scrolled) {
            if (!this.#scrolledSlots.length) {
                await this.#enterScrolled(resolved.index)
                return
            }
            const slotState = this.#scrolledSlots[resolved.index]
            if (slotState) {
                this.#scrolledIndex = resolved.index
                slotState.slot.scrollIntoView({ block: 'start' })
                slotState.visible = true
                await this.#loadScrolledPage(slotState)
                this.#reportLocation('page')
            }
            return
        }
        const spreadPos = this.getSpreadOf(section)
        if (!spreadPos) return
        await this.goToSpread(spreadPos.index, spreadPos.side, 'page')
    }
    async next() {
        if (this.#scrolled) {
            return this.goTo({ index: Math.min(this.book.sections.length - 1, this.#scrolledIndex + 1) })
        }
        const s = this.rtl ? this.#goLeft() : this.#goRight()
        if (!s) return this.goToSpread(this.#index + 1, this.rtl ? 'right' : 'left', 'page')
    }
    async prev() {
        if (this.#scrolled) {
            return this.goTo({ index: Math.max(0, this.#scrolledIndex - 1) })
        }
        const s = this.rtl ? this.#goRight() : this.#goLeft()
        if (!s) return this.goToSpread(this.#index - 1, this.rtl ? 'left' : 'right', 'page')
    }
    async scrollToAnchor(anchor) {
        const range = anchor?.startContainer ? anchor : null
        const doc = range?.startContainer?.ownerDocument
        if (!doc || !range) return
        const frame = this.getContents().find(c => c.doc === doc)
        if (!frame) return
        const hostRect = this.getBoundingClientRect()
        const frameRect = frame.iframe.getBoundingClientRect()
        const r = range.getBoundingClientRect()
        const absTop = frameRect.top + r.top - hostRect.top
        const absBottom = frameRect.top + r.bottom - hostRect.top
        if (absTop < 0 || absBottom > hostRect.height) {
            this.scrollTo({ top: Math.max(0, this.scrollTop + absTop - hostRect.height * 0.25), behavior: 'smooth' })
        }
    }
    getContents() {
        if (this.#scrolled) {
            return this.#scrolledSlots
                .filter(s => s.frame?.iframe?.contentDocument)
                .map(s => ({
                    index: s.frame.index,
                    doc: s.frame.iframe.contentDocument,
                    iframe: s.frame.iframe,
                    overlayer: s.frame.overlayer,
                }))
        }
        return [this.#center, this.#left, this.#right]
            .filter(f => f && !f.blank && f.iframe?.contentDocument)
            .map(f => ({
                index: f.index,
                doc: f.iframe.contentDocument,
                iframe: f.iframe,
                overlayer: f.overlayer,
            }))
    }
    destroy() {
        this.#observer.unobserve(this)
        this.#teardownScrolled()
    }
}

customElements.define('foliate-fxl', FixedLayout)
