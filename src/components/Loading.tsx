import { lazy, memo, Suspense, useEffect, useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Events, track } from '../lib/analytics'

const CatchingGame = lazy(() => import('./CatchingGame'))

const ART_IMAGES = [
  '/game/pan-empty.webp',
  '/game/pan-front.webp',
  '/game/broccoli.webp',
  '/game/carrot.webp',
  '/game/tomato.webp',
  '/game/egg.webp',
  '/game/cheese.webp',
]

const STEPS = [
  {
    label: 'Meals',
    message: 'Building your meals...',
    pct: 35,
  },
  {
    label: 'Recipes',
    message: 'Writing your recipes...',
    pct: 72,
  },
  {
    label: 'Done',
    message: 'Your plan is ready',
    pct: 100,
  },
]

const Loading = memo(function Loading({
  step,
  compact = false,
  storyPreview = false,
  progressId,
  allowPlayWhileWaiting = false,
  planReady = false,
  generationComplete = false,
  onGameOpenChange,
}: {
  step?: number
  compact?: boolean
  storyPreview?: boolean
  progressId?: string
  allowPlayWhileWaiting?: boolean
  planReady?: boolean
  generationComplete?: boolean
  onGameOpenChange?: (open: boolean) => void
}) {
  const [msgVisible, setMsgVisible] = useState(true)
  const [displayPct, setDisplayPct] = useState(STEPS[0].pct)
  const [progressStep, setProgressStep] = useState(0)
  const [previewStep, setPreviewStep] = useState(0)
  const [gameOpen, setGameOpen] = useState(false)
  const [promptVisible, setPromptVisible] = useState(false)
  const [showPlayLink, setShowPlayLink] = useState(false)
  const prevStepRef = useRef<number>(step ?? 0)
  const creepRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const promptPlayButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!progressId) {
      setProgressStep(0)
      return
    }
    if (generationComplete) return

    const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001'
    const controller = new AbortController()
    let active = true
    let timer: number
    const poll = async () => {
      try {
        const response = await fetch(`${backendUrl}/api/plan/progress/${encodeURIComponent(progressId)}`, {
          signal: controller.signal,
        })
        if (response.ok) {
          const result: unknown = await response.json()
          if (typeof result === 'object' && result !== null && 'stage' in result && result.stage === 'recipes') {
            setProgressStep(previous => Math.max(previous, 1))
          }
        }
      } catch {
        // Progress reporting is best-effort and must not affect generation.
      } finally {
        if (active) timer = window.setTimeout(poll, 3000)
      }
    }

    setProgressStep(0)
    timer = window.setTimeout(poll, 3000)
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [generationComplete, progressId])

  useEffect(() => {
    const images = ART_IMAGES.map(() => new Image())
    images.forEach((image, index) => {
      image.src = ART_IMAGES[index]
    })
  }, [])

  useEffect(() => {
    if (!compact && containerRef.current) {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      containerRef.current.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' })
    }
  }, [compact])

  useEffect(() => {
    if (!storyPreview || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const timer = window.setInterval(() => {
      setPreviewStep(previous => (previous + 1) % STEPS.length)
    }, 4200)
    return () => window.clearInterval(timer)
  }, [storyPreview])

  useEffect(() => {
    if (!allowPlayWhileWaiting || planReady || generationComplete) return
    const timer = window.setTimeout(() => setPromptVisible(true), 3000)
    return () => window.clearTimeout(timer)
  }, [allowPlayWhileWaiting, generationComplete, planReady])

  useEffect(() => {
    if (planReady || generationComplete) setPromptVisible(false)
  }, [generationComplete, planReady])

  useEffect(() => {
    if (!promptVisible) return
    promptPlayButtonRef.current?.focus()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setPromptVisible(false)
      setShowPlayLink(true)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [promptVisible])

  const activeStep = storyPreview
    ? previewStep
    : Math.min(Math.max(step ?? 0, progressStep), STEPS.length - 1)
  const current = STEPS[activeStep]
  const artSize = storyPreview ? 176 : compact ? 154 : 210
  const openGame = () => {
    setPromptVisible(false)
    setShowPlayLink(true)
    setGameOpen(true)
    onGameOpenChange?.(true)
    track(Events.CATCHING_GAME_STARTED)
  }
  const closeGame = () => {
    setGameOpen(false)
    if (!planReady) setShowPlayLink(true)
    onGameOpenChange?.(false)
    window.requestAnimationFrame(() => {
      containerRef.current?.scrollIntoView({ behavior: 'instant', block: 'center' })
    })
  }

  // Fade message on step change
  useEffect(() => {
    if (prevStepRef.current === activeStep) return
    prevStepRef.current = activeStep
    setMsgVisible(false)
    const t = setTimeout(() => setMsgVisible(true), 250)
    return () => clearTimeout(t)
  }, [activeStep])

  // Creep the progress bar forward while waiting, snap on real step change
  useEffect(() => {
    if (storyPreview) return
    if (creepRef.current) clearInterval(creepRef.current)

    // Snap to the real step's starting pct immediately
    const startPct = STEPS[activeStep].pct
    setDisplayPct(startPct)

    // Creep ceiling: midpoint between this step and the next, minus a small buffer
    const nextPct = activeStep < STEPS.length - 1 ? STEPS[activeStep + 1].pct : 100
    const ceiling = activeStep === STEPS.length - 1 ? 100 : startPct + (nextPct - startPct) * 0.75

    creepRef.current = setInterval(() => {
      setDisplayPct(prev => {
        if (prev >= ceiling) {
          if (creepRef.current) clearInterval(creepRef.current)
          return prev
        }
        // Slow down as it approaches ceiling (easing)
        const remaining = ceiling - prev
        const increment = Math.max(0.05, remaining * 0.008)
        return Math.min(prev + increment, ceiling)
      })
    }, 300)

    return () => {
      if (creepRef.current) clearInterval(creepRef.current)
    }
  }, [activeStep, storyPreview])

  return (
    <div
      ref={containerRef}
      className={`flex flex-col items-center justify-center ${compact ? 'h-full min-h-0 px-3' : 'min-h-[80vh] px-4 max-[639px]:px-2'}`}
    >
      <style>{`
        @keyframes loader-toss {
          0%, 12% { transform: translateY(0) rotate(0); animation-timing-function: cubic-bezier(.2,.7,.4,1); }
          48% { transform: translateY(var(--toss-height)) rotate(calc(var(--toss-rotation) / 2)); animation-timing-function: cubic-bezier(.6,0,.8,.3); }
          84%, 100% { transform: translateY(0) rotate(var(--toss-rotation)); }
        }
        @keyframes loader-pan {
          0% { transform: none; }
          8% { transform: translateY(7px) rotate(4deg); }
          17% { transform: translateY(-12px) rotate(-9deg); }
          34%, 78% { transform: none; }
          86% { transform: translateY(5px); }
          94%, 100% { transform: none; }
        }
        @keyframes loader-write {
          0% { stroke-dashoffset: 1; }
          14%, 88% { stroke-dashoffset: 0; opacity: 1; }
          96%, 100% { stroke-dashoffset: 0; opacity: 0; }
        }
        @keyframes loader-draw { to { stroke-dashoffset: 0; } }
        @keyframes loader-pop { to { transform: scale(1); } }
        @keyframes loader-progress-loop { to { width: 100%; } }
        .loader-art { position: absolute; inset: 0; width: 100%; height: 100%; margin: auto; opacity: 0; transform: scale(.92); transition: opacity .45s, transform .45s; overflow: visible; }
        .loader-art.is-active { opacity: 1; transform: none; }
        .loader-pan { transform-origin: 205px 120px; }
        .loader-art--meals.is-active .loader-pan { animation: loader-pan 1.5s infinite; }
        .loader-art--meals.is-active .loader-food { animation: loader-toss 1.5s infinite; }
        .loader-art--recipes .loader-line { stroke-dasharray: 1; stroke-dashoffset: 1; }
        .loader-art--recipes.is-active .loader-line { animation: loader-write 4.2s infinite linear; }
        .loader-art--done .loader-ring, .loader-art--done .loader-tick { stroke-dasharray: 1; stroke-dashoffset: 1; }
        .loader-art--done .loader-fill { transform: scale(0); transform-origin: 115px 115px; }
        .loader-art--done.is-active .loader-ring { animation: loader-draw .7s ease-out forwards; }
        .loader-art--done.is-active .loader-fill { animation: loader-pop .5s .6s cubic-bezier(.3,1.6,.5,1) forwards; }
        .loader-art--done.is-active .loader-tick { animation: loader-draw .45s .95s ease-out forwards; }
        .progress-fill { transition: width 0.8s cubic-bezier(0.4, 0, 0.2, 1); }
        .progress-fill--loop { width: 0%; animation: loader-progress-loop 12.6s linear infinite; }
        @media (prefers-reduced-motion: reduce) {
          .loader-art, .progress-fill, .loader-message { transition: none; }
          .loader-art--meals.is-active .loader-pan, .loader-food,
          .loader-art--recipes.is-active .loader-line,
          .loader-art--done.is-active .loader-ring,
          .loader-art--done.is-active .loader-fill,
          .loader-art--done.is-active .loader-tick { animation: none; }
          .loader-art--recipes.is-active .loader-line { stroke-dashoffset: 0; opacity: 1; }
          .loader-art--done .loader-ring, .loader-art--done .loader-tick { stroke-dashoffset: 0; }
          .loader-art--done .loader-fill { transform: scale(1); }
          .progress-fill--loop { animation: none; width: 100%; }
        }
      `}</style>

      <div className={`relative flex flex-col items-center w-full h-full mx-auto ${compact ? 'justify-center gap-5 max-[639px]:gap-3 px-4 py-3 max-[639px]:px-3 max-[639px]:py-2 bg-transparent border-0 shadow-none' : 'bg-white rounded-[32px] shadow-[0_20px_60px_rgba(107,33,168,0.10)] p-6 max-[639px]:p-4 sm:p-8 gap-5 max-[639px]:gap-5 max-w-[97vw] sm:max-w-sm'}`}>

        <div className={`relative shrink-0 ${storyPreview ? 'w-[160px] h-[160px] max-[639px]:w-[110px] max-[639px]:h-[110px]' : compact ? 'w-[154px] h-[154px] max-[639px]:w-[100px] max-[639px]:h-[100px]' : 'w-[210px] h-[210px] max-[639px]:w-[150px] max-[639px]:h-[150px]'}`} aria-hidden="true">
          <svg className={`loader-art loader-art--meals${activeStep === 0 ? ' is-active' : ''}`} viewBox="0 0 230 230" width={artSize} height={artSize}>
            <g className="loader-pan"><image href="/game/pan-empty.webp" x="5" y="117.1" width="220" height="104.9" /></g>
            <g transform="translate(41.8 173.2)"><g className="loader-food" style={{ '--toss-rotation': '-300deg', '--toss-height': '-92px' } as React.CSSProperties}><image href="/game/broccoli.webp" x="-23" y="-23" width="46" height="46" /></g></g>
            <g transform="translate(71.8 169.3)"><g className="loader-food" style={{ '--toss-rotation': '340deg', '--toss-height': '-120px', animationDelay: '.06s' } as React.CSSProperties}><image href="/game/carrot.webp" x="-23" y="-23" width="46" height="46" /></g></g>
            <g transform="translate(123.8 178)"><g className="loader-food" style={{ '--toss-rotation': '-360deg', '--toss-height': '-88px', animationDelay: '.12s' } as React.CSSProperties}><image href="/game/tomato.webp" x="-23" y="-23" width="46" height="46" /></g></g>
            <g transform="translate(65.4 182.7)"><g className="loader-food" style={{ '--toss-rotation': '300deg', '--toss-height': '-70px', animationDelay: '.16s' } as React.CSSProperties}><image href="/game/egg.webp" x="-23" y="-23" width="46" height="46" /></g></g>
            <g transform="translate(100.2 179.5)"><g className="loader-food" style={{ '--toss-rotation': '-320deg', '--toss-height': '-108px', animationDelay: '.09s' } as React.CSSProperties}><image href="/game/cheese.webp" x="-23" y="-23" width="46" height="46" /></g></g>
            <g className="loader-pan"><image href="/game/pan-front.webp" x="5" y="117.1" width="220" height="104.9" /></g>
          </svg>
          <svg className={`loader-art loader-art--recipes${activeStep === 1 ? ' is-active' : ''}`} viewBox="0 0 230 230" width={artSize} height={artSize}>
            <path d="M74 20H137L184 70V186Q184 210 160 210H74Q50 210 50 186V44Q50 20 74 20Z" fill="#fff" stroke="#17121c" strokeWidth="8" strokeLinejoin="round" />
            <path d="M172 76V188Q172 199 160 199H76Q100 188 156 186Q168 182 172 76Z" fill="#f1e6ff" />
            <path d="M137 20V48Q139 69 162 70H184Z" fill="#c084fc" stroke="#17121c" strokeWidth="8" strokeLinejoin="round" />
            <g fill="none" strokeLinecap="round" strokeWidth="10">
              <path className="loader-line" pathLength="1" d="M76 64H112" stroke="#9333ea" />
              <path className="loader-line" pathLength="1" d="M76 96H156" stroke="#a855f7" style={{ animationDelay: '.55s' }} />
              <path className="loader-line" pathLength="1" d="M76 122H156" stroke="#a855f7" style={{ animationDelay: '1.1s' }} />
              <path className="loader-line" pathLength="1" d="M76 148H156" stroke="#a855f7" style={{ animationDelay: '1.65s' }} />
              <path className="loader-line" pathLength="1" d="M76 174H128" stroke="#a855f7" style={{ animationDelay: '2.2s' }} />
            </g>
          </svg>
          <svg className={`loader-art loader-art--done${activeStep === 2 ? ' is-active' : ''}`} viewBox="0 0 230 230" width={artSize} height={artSize}>
            <circle className="loader-fill" cx="115" cy="115" r="72" fill="#22c55e" />
            <circle className="loader-ring" pathLength="1" cx="115" cy="115" r="72" fill="none" stroke="#16a34a" strokeWidth="9" strokeLinecap="round" transform="rotate(-90 115 115)" />
            <path className="loader-tick" pathLength="1" d="M82 118L106 142L150 93" fill="none" stroke="#fff" strokeWidth="15" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>

        {/* Title + step message */}
        <div className={`text-center w-full ${storyPreview ? 'space-y-6 max-[639px]:space-y-5' : 'space-y-4 max-[639px]:space-y-5'}`}>
          <h3 className={`${storyPreview ? 'text-lg' : 'text-xl md:text-[25px]'} font-bold text-gray-900 tracking-tight leading-tight`}>
            Generating your meal plan
          </h3>
          <p
            className={`loader-message ${storyPreview ? 'text-[13px]' : 'text-sm'} text-gray-400 font-semibold h-5 transition-all duration-300`}
            style={{
              opacity: msgVisible ? 1 : 0,
              transform: msgVisible ? 'translateY(0)' : 'translateY(4px)',
            }}
          >
            {current.message}
          </p>
          <p className={`${storyPreview ? 'text-[12px] leading-snug' : 'text-sm leading-relaxed'} text-gray-400/70 font-medium`}>
            Hang tight. This can take a minute. Your meal plan will be ready soon.
          </p>
        </div>

        {/* Progress bar: creeps forward in real time */}
        <div className="w-full bg-purple-100 rounded-full h-2 overflow-hidden">
          <div
            className={`progress-fill h-full rounded-full bg-gradient-to-r from-purple-500 to-purple-600${storyPreview ? ' progress-fill--loop' : ''}`}
            style={storyPreview ? undefined : { width: `${displayPct}%` }}
          />
        </div>

        {allowPlayWhileWaiting && showPlayLink && !planReady && !generationComplete && (
          <button
            type="button"
            onClick={openGame}
            className="text-xs font-semibold text-purple-700 underline-offset-4 transition-colors hover:text-purple-900 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-600"
          >
            Play game
          </button>
        )}

      </div>
      {promptVisible && allowPlayWhileWaiting && !planReady && !generationComplete && createPortal(
        <div className="fixed inset-0 z-[2147483001] grid place-items-center overflow-y-auto bg-purple-950/30 p-5 backdrop-blur-md" role="presentation">
          <style>{`
            @keyframes play-waiting-pop {
              from { opacity: 0; transform: translateY(14px) scale(0.94); }
              to { opacity: 1; transform: translateY(0) scale(1); }
            }
            .play-waiting-card { animation: play-waiting-pop 420ms cubic-bezier(0.2, 1.35, 0.35, 1) both; }
            @media (prefers-reduced-motion: reduce) {
              .play-waiting-card { animation: none; }
              .play-waiting-button { transition: none; }
            }
          `}</style>
          <section
            className="play-waiting-card w-full max-w-[420px] rounded-[32px] border border-white/80 bg-white/90 px-6 py-8 text-center shadow-[0_24px_80px_rgba(45,29,61,0.2)] sm:px-[30px] sm:py-9"
            role="dialog"
            aria-modal="true"
            aria-labelledby="play-waiting-title"
          >
            <img className="mx-auto mb-4 h-auto w-44 max-w-full object-contain" src="/game/basket.webp" alt="" aria-hidden="true" />
            <h2 id="play-waiting-title" className="text-2xl font-bold tracking-tight text-[#261b30]">Play while you wait?</h2>
            <p className="mb-6 mt-3 text-[15px] leading-relaxed text-[#746a7d]">Catch the groceries, dodge the junk. Your plan will be ready before you lose a life.</p>
            <button
              ref={promptPlayButtonRef}
              className="play-waiting-button mb-3 min-h-[52px] w-full rounded-[17px] bg-purple-700 px-5 py-3 text-[15px] font-bold text-white shadow-[0_9px_24px_rgba(126,34,206,0.22)] transition-transform hover:bg-purple-800 active:scale-[0.975] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-600"
              type="button"
              onClick={openGame}
            >
              Play
            </button>
            <button
              className="play-waiting-button min-h-11 w-full rounded-[17px] px-5 py-2 text-sm font-semibold text-purple-800 transition-transform hover:bg-purple-50 active:scale-[0.975] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-600"
              type="button"
              onClick={() => {
                setPromptVisible(false)
                setShowPlayLink(true)
              }}
            >
              No thanks
            </button>
          </section>
        </div>,
        document.body
      )}
      {gameOpen && createPortal(
        <Suspense fallback={<div className="fixed inset-0 z-[2147483000] grid place-items-center bg-white text-sm font-semibold text-purple-700">Loading game…</div>}>
          <CatchingGame planReady={planReady} onClose={closeGame} />
        </Suspense>,
        document.body
      )}
    </div>
  )
})

export default Loading
