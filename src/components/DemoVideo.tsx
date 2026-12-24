import { useEffect, useRef, useState } from 'react'
import { Play } from 'lucide-react'

const VIDEO_URL = '/edible-demo.mp4'
const POSTER_URL = '/edible-demo-poster.jpg'

export default function DemoVideo() {
	const videoRef = useRef<HTMLVideoElement>(null)
	const manuallyPausedRef = useRef(false)
	const [isPlaying, setIsPlaying] = useState(false)
	const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean | null>(null)

	useEffect(() => {
		const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
		const updatePreference = () => setPrefersReducedMotion(mediaQuery.matches)
		updatePreference()
		mediaQuery.addEventListener('change', updatePreference)
		return () => mediaQuery.removeEventListener('change', updatePreference)
	}, [])

	useEffect(() => {
		const video = videoRef.current
		if (!video || prefersReducedMotion === null) return

		const observer = new IntersectionObserver(([entry]) => {
			const isVisible = entry.isIntersecting && entry.intersectionRatio >= 0.4
			if (isVisible && !prefersReducedMotion && !manuallyPausedRef.current) {
				void video.play().catch(() => {})
			} else if (!isVisible) {
				manuallyPausedRef.current = false
				video.pause()
				setIsPlaying(false)
			}
		}, { threshold: 0.4 })

		observer.observe(video)
		return () => observer.disconnect()
	}, [prefersReducedMotion])

	const togglePlayback = () => {
		const video = videoRef.current
		if (!video) return

		if (video.paused) {
			manuallyPausedRef.current = false
			void video.play().catch(() => {})
		} else {
			manuallyPausedRef.current = true
			video.pause()
		}
	}

	return (
		<section aria-labelledby="demo-video-heading" className="py-12 md:py-20 bg-white">
			<div className="max-w-6xl mx-auto px-6 sm:px-6 md:px-8 text-center">
				<p className="text-sm sm:text-base font-bold uppercase tracking-[0.18em] text-purple-600 mb-3">See it in action</p>
				<h2 id="demo-video-heading" className="text-2xl sm:text-3xl md:text-4xl font-extrabold text-gray-900 mb-3">
					Watch Edible turn groceries into meals
				</h2>
				<p className="text-sm sm:text-base text-gray-600 max-w-xl mx-auto leading-relaxed mb-8 md:mb-10">
					Watch a real grocery list turn into a full week of meals in seconds.
				</p>

				<div
					role="button"
					tabIndex={0}
					aria-label={isPlaying ? 'Pause demo video' : 'Play demo video'}
					aria-pressed={isPlaying}
					onClick={togglePlayback}
					onKeyDown={(event) => {
						if (event.key === 'Enter' || event.key === ' ') {
							event.preventDefault()
							togglePlayback()
						}
					}}
					className="relative mx-auto w-[78vw] max-w-[300px] md:w-full md:max-w-[320px] aspect-[720/1477] bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-600 focus-visible:outline-offset-4"
				>
					<video
						ref={videoRef}
						className="block h-full w-full object-fill"
						src={VIDEO_URL}
						poster={POSTER_URL}
						width={720}
						height={1477}
						style={{
							WebkitMaskImage: 'url(/phone-mask.png)',
							maskImage: 'url(/phone-mask.png)',
							WebkitMaskSize: '100% 100%',
							maskSize: '100% 100%',
							WebkitMaskRepeat: 'no-repeat',
							maskRepeat: 'no-repeat',
							WebkitMaskPosition: 'center',
							maskPosition: 'center',
						}}
						muted
						loop
						playsInline
						preload="metadata"
						onPlay={() => setIsPlaying(true)}
						onPause={() => setIsPlaying(false)}
					/>
					{!isPlaying && (
						<span className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
							<span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/90 text-purple-600">
								<Play className="h-5 w-5 fill-current ml-0.5" />
							</span>
						</span>
					)}
				</div>
			</div>
		</section>
	)
}
