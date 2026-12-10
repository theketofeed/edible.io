import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Heart, ShoppingBasket, X } from 'lucide-react'
import { Events, track } from '../lib/analytics'
import './CatchingGame.css'

const GROCERY_ITEMS = ['apple', 'banana', 'carrot', 'broccoli', 'tomato', 'bread', 'milk', 'cheese', 'egg', 'fish'] as const
const JUNK_ITEMS = ['shoe', 'sock', 'wrench', 'battery', 'paperclip', 'teddy'] as const
const ALL_ITEMS = [...GROCERY_ITEMS, ...JUNK_ITEMS] as const

const INITIAL_FALL_SPEED = 115
const FALL_SPEED_INCREASE_PER_SECOND = 5
const INITIAL_SPAWN_INTERVAL_MS = 1450
const MIN_SPAWN_INTERVAL_MS = 560
const SPAWN_INTERVAL_DECREASE_PER_SECOND = 16
const ITEM_SIZE = 52
const BASKET_WIDTH = 144
const BASKET_BOTTOM_OFFSET = 24
const BASKET_MOVE_SPEED = 620
const STARTING_LIVES = 3

type ItemName = typeof ALL_ITEMS[number]
type CaughtItem = {
	name: ItemName
	startX: number
	startY: number
	targetX: number
	targetY: number
	elapsed: number
	rotation: number
}
type FallingItem = {
	id: number
	name: ItemName
	grocery: boolean
	x: number
	y: number
}

type CatchingGameProps = {
	planReady: boolean
	onClose: () => void
}

const ITEM_SOURCES = Object.fromEntries(
	ALL_ITEMS.map((name) => [name, `/game/${name}.webp`])
) as Record<ItemName, string>
const BASKET_FRONT_SOURCE = '/game/basket-front.webp'
const PLAN_READY_SOURCE = '/game/pan.webp'
const GAME_OVER_SOURCE = '/game/broken-heart.webp'

export default function CatchingGame({ planReady, onClose }: CatchingGameProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null)
	const headerRef = useRef<HTMLElement>(null)
	const imagesRef = useRef<{
		items: Partial<Record<ItemName, HTMLImageElement>>
		basket?: HTMLImageElement
		basketFront?: HTMLImageElement
		planReady?: HTMLImageElement
		gameOver?: HTMLImageElement
	}>({ items: {} })
	const basketXRef = useRef(0)
	const activePointerRef = useRef<number | null>(null)
	const itemsRef = useRef<FallingItem[]>([])
	const caughtItemsRef = useRef<CaughtItem[]>([])
	const basketShakeRef = useRef(0)
	const nextItemIdRef = useRef(0)
	const scoreRef = useRef(0)
	const livesRef = useRef(STARTING_LIVES)
	const elapsedSecondsRef = useRef(0)
	const timeUntilSpawnRef = useRef(0.8)
	const [imagesReady, setImagesReady] = useState(false)
	const [imageError, setImageError] = useState(false)
	const [score, setScore] = useState(0)
	const [lives, setLives] = useState(STARTING_LIVES)
	const [gameOver, setGameOver] = useState(false)
	const [gameSession, setGameSession] = useState(0)
	const [showMoveHint, setShowMoveHint] = useState(true)

	useEffect(() => {
		const timer = window.setTimeout(() => setShowMoveHint(false), 2000)
		return () => window.clearTimeout(timer)
	}, [])

	useEffect(() => {
		const previousOverflow = document.body.style.overflow
		document.body.style.overflow = 'hidden'
		return () => {
			document.body.style.overflow = previousOverflow
		}
	}, [])

	useEffect(() => {
		let cancelled = false
		const loadImage = (source: string) => new Promise<HTMLImageElement>((resolve, reject) => {
			const image = new Image()
			image.onload = () => resolve(image)
			image.onerror = () => reject(new Error(`Unable to load ${source}`))
			image.src = source
		})
		const itemEntries = ALL_ITEMS.map(async (name) => [name, await loadImage(ITEM_SOURCES[name])] as const)

		Promise.all([
			Promise.all(itemEntries),
			loadImage('/game/basket.webp'),
			loadImage(BASKET_FRONT_SOURCE),
			loadImage(PLAN_READY_SOURCE),
			loadImage(GAME_OVER_SOURCE),
		]).then(([itemEntries, basket, basketFront, planReadyImage, gameOverImage]) => {
			if (cancelled) return
			imagesRef.current.items = Object.fromEntries(itemEntries) as Record<ItemName, HTMLImageElement>
			imagesRef.current.basket = basket
			imagesRef.current.basketFront = basketFront
			imagesRef.current.planReady = planReadyImage
			imagesRef.current.gameOver = gameOverImage
			setImagesReady(true)
		}).catch((error: unknown) => {
			console.error('[CatchingGame] Failed to preload game images:', error)
			if (!cancelled) setImageError(true)
		})

		return () => {
			cancelled = true
		}
	}, [])

	const moveBasket = useCallback((x: number) => {
		const canvas = canvasRef.current
		if (!canvas) return
		const bounds = canvas.getBoundingClientRect()
		const relativeX = x - bounds.left
		const halfBasket = BASKET_WIDTH / 2
		basketXRef.current = bounds.width < BASKET_WIDTH
			? bounds.width / 2
			: Math.max(halfBasket, Math.min(bounds.width - halfBasket, relativeX))
	}, [])

	useEffect(() => {
		const canvas = canvasRef.current
		const context = canvas?.getContext('2d')
		if (!canvas || !context || !imagesReady || gameOver || planReady || imageError) return

		let animationFrame = 0
		let lastTimestamp = 0
		let visible = document.visibilityState === 'visible'

		const drawFrame = (timestamp: number) => {
			if (!visible) return
			const bounds = canvas.getBoundingClientRect()
			const width = bounds.width
			const height = bounds.height
			if (!width || !height) {
				animationFrame = window.requestAnimationFrame(drawFrame)
				return
			}

			const pixelRatio = Math.min(window.devicePixelRatio || 1, 2)
			const backingWidth = Math.round(width * pixelRatio)
			const backingHeight = Math.round(height * pixelRatio)
			if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
				canvas.width = backingWidth
				canvas.height = backingHeight
			}
			context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)

			const deltaSeconds = lastTimestamp ? Math.min((timestamp - lastTimestamp) / 1000, 0.05) : 0
			lastTimestamp = timestamp
			elapsedSecondsRef.current += deltaSeconds
			timeUntilSpawnRef.current -= deltaSeconds

			const basketImage = imagesRef.current.basket
			const basketHeight = basketImage
				? BASKET_WIDTH * basketImage.naturalHeight / basketImage.naturalWidth
				: BASKET_WIDTH * 0.7
			const headerBottom = headerRef.current?.getBoundingClientRect().bottom ?? bounds.top
			const spawnY = Math.max(0, headerBottom - bounds.top + 16)
			const safeBottom = Number.parseFloat(getComputedStyle(canvas).getPropertyValue('--safe-area-bottom')) || 0
			const basketY = height - basketHeight - Math.max(BASKET_BOTTOM_OFFSET, safeBottom + 16)
			if (!basketXRef.current) basketXRef.current = width / 2
			basketXRef.current = width < BASKET_WIDTH
				? width / 2
				: Math.max(BASKET_WIDTH / 2, Math.min(width - BASKET_WIDTH / 2, basketXRef.current))

			const fallSpeed = INITIAL_FALL_SPEED + elapsedSecondsRef.current * FALL_SPEED_INCREASE_PER_SECOND
			const spawnInterval = Math.max(
				MIN_SPAWN_INTERVAL_MS,
				INITIAL_SPAWN_INTERVAL_MS - elapsedSecondsRef.current * SPAWN_INTERVAL_DECREASE_PER_SECOND
			) / 1000
			while (timeUntilSpawnRef.current <= 0) {
				const grocery = Math.random() < 0.7
				const itemPool = grocery ? GROCERY_ITEMS : JUNK_ITEMS
				const name = itemPool[Math.floor(Math.random() * itemPool.length)]
				const catchTime = Math.max(0, (basketY - spawnY) / fallSpeed)
				const reachableDistance = BASKET_MOVE_SPEED * catchTime + BASKET_WIDTH / 2 + ITEM_SIZE / 2
				const viewportMinimumX = Math.min(ITEM_SIZE / 2, width / 2)
				const viewportMaximumX = Math.max(width - ITEM_SIZE / 2, width / 2)
				const minimumX = Math.max(viewportMinimumX, basketXRef.current - reachableDistance)
				const maximumX = Math.min(viewportMaximumX, basketXRef.current + reachableDistance)
				itemsRef.current.push({
					id: nextItemIdRef.current++,
					name,
					grocery,
					x: minimumX + Math.random() * Math.max(0, maximumX - minimumX),
					y: spawnY,
				})
				timeUntilSpawnRef.current += spawnInterval
			}

			let nextScore = scoreRef.current
			let nextLives = livesRef.current
			const remainingItems: FallingItem[] = []

			for (const item of itemsRef.current) {
				item.y += fallSpeed * deltaSeconds
				const basketOverlap = item.x + ITEM_SIZE / 2 >= basketXRef.current - BASKET_WIDTH / 2
					&& item.x - ITEM_SIZE / 2 <= basketXRef.current + BASKET_WIDTH / 2
				const caught = basketOverlap && item.y + ITEM_SIZE >= basketY && item.y <= basketY + basketHeight

				if (caught) {
					if (item.grocery) {
						nextScore += 1
						const caughtCenterX = (item.x - (basketXRef.current - BASKET_WIDTH / 2)) / BASKET_WIDTH
						const caughtCenterY = (item.y + ITEM_SIZE / 2 - basketY) / basketHeight
						caughtItemsRef.current.push({
							name: item.name,
							startX: caughtCenterX,
							startY: caughtCenterY,
							targetX: Math.max(0.25, Math.min(0.75, caughtCenterX)),
							targetY: 0.14 + Math.random() * 0.08,
							elapsed: 0,
							rotation: (Math.random() - 0.5) * 0.24,
						})
						caughtItemsRef.current = caughtItemsRef.current.slice(-8)
					} else {
						nextLives -= 1
						basketShakeRef.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 0.32
					}
				} else if (item.y > height) {
					if (item.grocery) nextLives -= 1
				} else {
					remainingItems.push(item)
				}
			}
			itemsRef.current = remainingItems

			context.clearRect(0, 0, width, height)
			for (const item of remainingItems) {
				const image = imagesRef.current.items[item.name]
				if (image) context.drawImage(image, item.x - ITEM_SIZE / 2, item.y, ITEM_SIZE, ITEM_SIZE)
			}
			if (basketImage) {
				basketShakeRef.current = Math.max(0, basketShakeRef.current - deltaSeconds)
				const shakeOffset = basketShakeRef.current > 0
					? Math.sin((0.32 - basketShakeRef.current) * 90) * 6
					: 0
				const basketDrawX = basketXRef.current - BASKET_WIDTH / 2 + shakeOffset
				context.drawImage(basketImage, basketDrawX, basketY, BASKET_WIDTH, basketHeight)
				for (const item of caughtItemsRef.current) {
					const image = imagesRef.current.items[item.name]
					if (!image) continue
					item.elapsed = Math.min(0.2, item.elapsed + deltaSeconds)
					const progress = item.elapsed / 0.2
					const easedProgress = 1 - (1 - progress) ** 3
					const centerX = item.startX + (item.targetX - item.startX) * easedProgress
					const centerY = item.startY + (item.targetY - item.startY) * easedProgress
					const itemSize = BASKET_WIDTH * 0.27
					context.save()
					context.translate(basketDrawX + centerX * BASKET_WIDTH, basketY + centerY * basketHeight)
					context.rotate(item.rotation)
					context.drawImage(image, -itemSize / 2, -itemSize / 2, itemSize, itemSize)
					context.restore()
				}
				if (imagesRef.current.basketFront) {
					context.drawImage(imagesRef.current.basketFront, basketDrawX, basketY, BASKET_WIDTH, basketHeight)
				}
			}

			if (nextScore !== scoreRef.current) {
				scoreRef.current = nextScore
				setScore(nextScore)
			}
			if (nextLives !== livesRef.current) {
				livesRef.current = nextLives
				setLives(nextLives)
			}
			if (nextLives <= 0) {
				track(Events.CATCHING_GAME_OVER, { score: nextScore })
				setGameOver(true)
				return
			}
			animationFrame = window.requestAnimationFrame(drawFrame)
		}

		const handleVisibilityChange = () => {
			visible = document.visibilityState === 'visible'
			if (!visible) {
				window.cancelAnimationFrame(animationFrame)
				lastTimestamp = 0
				return
			}
			lastTimestamp = 0
			animationFrame = window.requestAnimationFrame(drawFrame)
		}

		document.addEventListener('visibilitychange', handleVisibilityChange)
		if (visible) animationFrame = window.requestAnimationFrame(drawFrame)
		return () => {
			document.removeEventListener('visibilitychange', handleVisibilityChange)
			window.cancelAnimationFrame(animationFrame)
		}
	}, [gameOver, gameSession, imageError, imagesReady, planReady])

	useEffect(() => {
		if (gameOver || planReady) return
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
			event.preventDefault()
			const canvas = canvasRef.current
			if (!canvas) return
			const bounds = canvas.getBoundingClientRect()
			const step = 38
			const currentX = basketXRef.current || bounds.width / 2
			moveBasket(bounds.left + currentX + (event.key === 'ArrowLeft' ? -step : step))
		}
		window.addEventListener('keydown', handleKeyDown)
		return () => window.removeEventListener('keydown', handleKeyDown)
	}, [gameOver, moveBasket, planReady])

	const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
		activePointerRef.current = event.pointerId
		event.currentTarget.setPointerCapture(event.pointerId)
		moveBasket(event.clientX)
	}

	const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
		if (activePointerRef.current === event.pointerId) moveBasket(event.clientX)
	}

	const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
		if (activePointerRef.current === event.pointerId) activePointerRef.current = null
	}

	const playAgain = () => {
		itemsRef.current = []
		caughtItemsRef.current = []
		basketShakeRef.current = 0
		nextItemIdRef.current = 0
		basketXRef.current = 0
		scoreRef.current = 0
		livesRef.current = STARTING_LIVES
		elapsedSecondsRef.current = 0
		timeUntilSpawnRef.current = 0.8
		setScore(0)
		setLives(STARTING_LIVES)
		setGameOver(false)
		setGameSession((session) => session + 1)
	}

	return (
		<div className="catching-game" role="application" aria-label="Grocery Catch game">
			<header className="catching-game__header" ref={headerRef}>
				<div className="catching-game__brand">
					<div className="catching-game__logo" aria-hidden="true">
						<ShoppingBasket size={22} />
					</div>
					<div className="catching-game__title">
						<h1>Grocery Catch</h1>
						<p>Catch the groceries. Dodge the junk.</p>
					</div>
				</div>
				<div className="catching-game__stats">
					<div className="catching-game__score">
						<span>Score</span>
						<strong aria-live="polite">{score}</strong>
					</div>
					<div className="catching-game__lives" aria-label={`${lives} ${lives === 1 ? 'life' : 'lives'} left`}>
						{Array.from({ length: STARTING_LIVES }, (_, index) => (
							<Heart
								key={index}
								size={20}
								className={index < lives ? 'is-alive' : 'is-lost'}
								fill={index < lives ? 'currentColor' : 'none'}
								aria-hidden="true"
							/>
						))}
					</div>
				</div>
				<button className="catching-game__close" type="button" aria-label="Close game" onClick={onClose}>
					<X size={22} aria-hidden="true" />
				</button>
			</header>

			<canvas
				ref={canvasRef}
				className="catching-game__canvas"
				aria-label="Catch groceries in the basket and avoid junk. Drag to move or use the arrow keys."
				onPointerDown={handlePointerDown}
				onPointerMove={handlePointerMove}
				onPointerUp={handlePointerUp}
				onPointerCancel={handlePointerUp}
			/>

			{imagesReady && !gameOver && !planReady && (
				<div className={`catching-game__instructions${showMoveHint ? '' : ' is-hidden'}`} aria-hidden="true">Drag to move</div>
			)}
			{imageError && (
				<div className="catching-game__modal-layer">
					<div className="catching-game__modal" role="alert">
						<h2>Game images could not load</h2>
						<p>Please refresh the page and try again.</p>
						<button className="catching-game__primary-button" type="button" onClick={onClose}>Close game</button>
					</div>
				</div>
			)}
			{!imagesReady && !imageError && (
				<div className="catching-game__loading" role="status">Getting the groceries ready…</div>
			)}
			{planReady && (
				<div className="catching-game__modal-layer">
					<div className="catching-game__modal" role="dialog" aria-modal="true" aria-labelledby="plan-ready-title">
						<img className="catching-game__modal-image" src={imagesRef.current.planReady?.src ?? PLAN_READY_SOURCE} alt="" aria-hidden="true" />
						<h2 id="plan-ready-title">Meal plan is ready</h2>
						<p>Your groceries are ready to become something delicious.</p>
						<button className="catching-game__primary-button" type="button" onClick={onClose}>
							Back to my meal plan
						</button>
					</div>
				</div>
			)}
			{gameOver && !planReady && (
				<div className="catching-game__modal-layer">
					<div className="catching-game__modal" role="dialog" aria-modal="true" aria-labelledby="game-over-title">
						<img className="catching-game__modal-image" src={imagesRef.current.gameOver?.src ?? GAME_OVER_SOURCE} alt="" aria-hidden="true" />
						<h2 id="game-over-title">Game over</h2>
						<p>You scored <strong>{score}</strong>. Want another go?</p>
						<button className="catching-game__primary-button" type="button" onClick={playAgain}>Play again</button>
					</div>
				</div>
			)}
		</div>
	)
}
