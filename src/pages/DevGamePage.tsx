import { useState } from 'react'
import CatchingGame from '../components/CatchingGame'
import './DevGamePage.css'

export default function DevGamePage() {
	const [isPlaying, setIsPlaying] = useState(false)
	const [planReady, setPlanReady] = useState(false)

	const closeGame = () => {
		setIsPlaying(false)
		setPlanReady(false)
	}

	if (!isPlaying) {
		return (
			<main className="dev-game-home">
				<button type="button" className="dev-game-play" onClick={() => setIsPlaying(true)}>Play</button>
			</main>
		)
	}

	return (
		<>
			<CatchingGame planReady={planReady} onClose={closeGame} />
			{!planReady && (
				<button
					type="button"
					className="dev-game-simulate"
					onClick={() => setPlanReady(true)}
				>
					Simulate plan ready
				</button>
			)}
		</>
	)
}
