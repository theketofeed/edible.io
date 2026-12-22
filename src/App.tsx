import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { track, Events } from './lib/analytics'
import { ArrowUp, AlertCircle, ArrowLeft, Lock, ArrowUpRight } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { BrowserRouter as Router, Routes, Route, useNavigate, useParams, useLocation } from 'react-router-dom'
import Header from './components/Header'
import logo from './assets/favicon.png'
import HeroSection from './components/HeroSection'
import UploadArea from './components/UploadArea'
import GroceryReviewList from './components/GroceryReviewList'
import DietSelector from './components/DietSelector'
import Loading from './components/Loading'
import Results from './components/Results'
import RecipeDetail from './components/RecipeDetail'
import ErrorBoundary from './components/ErrorBoundary'
import HowItWorksSticky from './components/HowItWorksSticky'
import DemoVideo from './components/DemoVideo'
import ComparisonSection from './components/ComparisonSection'
import Testimonials from './components/Testimonials'
import FinalCTA from './components/FinalCTA'
import FAQ from './components/FAQ'
import Footer from './components/Footer'
import AuthModal from './components/AuthModal'
import ProfileModal from './components/Profilemodal'
import PricingModal from './components/PricingModal'
import PricingSection from './components/PricingSection'
import { useAuth } from './context/AuthContext'
import { usePlan } from './hooks/usePlan'
import { generateMealPlan } from './lib/mealPlanGenerator'
import { readPlanDraft, writePlanDraft } from './lib/planDraft'
import { createCheckout } from './lib/checkout'
import type { DietType, MealPlanResult } from './utils/types'
import type { ProductType } from './lib/checkout'
import { useReactToPrint } from 'react-to-print'
import { downloadPlanAsPDF } from './utils/pdfHelper'
import ToastContainer, { ToastKind, ToastMessage } from './components/Toast'
import ReceiptConfirmation from './components/ReceiptConfirmation'
import { parseReceiptWithGemini, ParsedItem } from './services/receiptParser'
import SharedPlan from './pages/SharedPlan'
import EdibleDashboard from './pages/dashboard'
import PaymentSuccess from './pages/PaymentSuccess'
import Privacy from './pages/Privacy'
import Terms from './pages/Terms'
import PricingPage from './pages/PricingPage'
import HowItWorksPage from './pages/HowItWorksPage'
import FAQPage from './pages/FAQPage'
import BestMealPlanningApps from './pages/BestMealPlanningApps'
import HealthyGroceryList from './pages/HealthyGroceryList'
import AnyListAlternative from './pages/AnyListAlternative'
import Blog from './pages/Blog'
import JsonLd from './components/JsonLd'
import Seo from './components/Seo'
import { SITE_URL } from './lib/seo'
import { getDietFilteredTotalKcal, getPlanDurationOptions, usePlanCapacity } from './lib/planDuration'
import { cleanGroceryList, parseGroceryItem } from './utils/grocery'

const ORGANIZATION_SCHEMA = {
	'@context': 'https://schema.org',
	'@type': 'Organization',
	name: 'Edible',
	url: SITE_URL,
	logo: `${SITE_URL}/logo.png`,
	description: 'Edible is an AI-powered meal planning app that turns your grocery list, receipt, or a photo of your kitchen into a complete, personalized weekly meal plan with recipes, instantly.',
}

function MainContent() {
	const navigate = useNavigate()
	const location = useLocation()
	const { user } = useAuth()
	const { checkGenerationLimit, incrementGenerationCount } = usePlan()
	const [authOpen, setAuthOpen] = useState(false)
	const [profileOpen, setProfileOpen] = useState(false)
	const [pricingOpen, setPricingOpen] = useState(false)
	const [pricingTrigger, setPricingTrigger] = useState<string>('')
	const [pendingCheckout, setPendingCheckout] = useState<ProductType | null>(() => {
		const saved = sessionStorage.getItem('pendingCheckout')
		if (saved) { sessionStorage.removeItem('pendingCheckout'); return saved as ProductType }
		return null
	})

	// Auto-close modal when login succeeds
	useEffect(() => {
		if (user) setAuthOpen(false)
	}, [user])

	// Handle post-login checkout redirect
	// eslint-disable-next-line react-hooks/exhaustive-deps
	useEffect(() => {
		console.log('[Checkout Debug] effect fired. user:', user?.id, 'pendingCheckout:', pendingCheckout)
		if (user && pendingCheckout) {
			console.log('[Checkout Debug] conditions met, calling createCheckout')
			const productType = pendingCheckout
			setPendingCheckout(null)
			;(async () => {
				const result = await createCheckout(productType, user.id, user.email!)
				console.log('[Checkout Debug] createCheckout result:', result)
				if (result.success && result.url) {
					window.location.href = result.url
				} else {
					showToast('error', result.error || 'Something went wrong. Please try again.')
				}
			})()
		}
	}, [user, pendingCheckout])

	const [diet, setDiet] = useState<DietType>('Balanced')
	const [servings, setServings] = useState(1)
	const [groceryItems, setGroceryItems] = useState<string[]>([])
	const [planDaysSelection, setPlanDaysSelection] = useState<number | 'auto'>('auto')
	const [sourceText, setSourceText] = useState('')
	const [isLoading, setIsLoading] = useState(false)
	const [loadingStep, setLoadingStep] = useState(0)
	const [progressId, setProgressId] = useState<string | undefined>()
	const [planReadyForGame, setPlanReadyForGame] = useState(false)
	const [generationComplete, setGenerationComplete] = useState(false)
	const gameOpenRef = useRef(false)
	const planReadyRef = useRef(false)
	const loadingReturnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [aiUnavailable, setAiUnavailable] = useState(false)
	const [result, setResult] = useState<MealPlanResult | null>(null)
	const printRef = useRef<HTMLDivElement | null>(null)
	const [toasts, setToasts] = useState<ToastMessage[]>([])

	// Smart Parsing State
	const [isParsing, setIsParsing] = useState(false)
	const [showConfirmation, setShowConfirmation] = useState(false)
	const [parsedItems, setParsedItems] = useState<ParsedItem[]>([])

	const showToast = useCallback((type: ToastKind, message: string, autoClose = 4200) => {
		const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`
		setToasts((prev) => [...prev, { id, type, message, autoClose }])
	}, [])

	const dismissToast = useCallback((id: string) => {
		setToasts((prev) => prev.filter((toast) => toast.id !== id))
	}, [])

	const handleRequireAuthForCheckout = useCallback((productType: ProductType) => {
		console.log('[Checkout Debug] handleRequireAuthForCheckout called with:', productType)
		setPendingCheckout(productType)
		sessionStorage.setItem('pendingCheckout', productType)
		setPricingOpen(false)
		setAuthOpen(true)
	}, [])

	const canGenerate = useMemo(() => groceryItems.length > 0, [groceryItems])
	const { allowed: canGenerateMore } = checkGenerationLimit()
	const capacity = usePlanCapacity(groceryItems)
	const dietCapacityKcal = getDietFilteredTotalKcal(capacity.items, diet) ?? capacity.totalKcal

	const durationOptions = useMemo(
		() => getPlanDurationOptions(groceryItems, servings, dietCapacityKcal),
		[groceryItems, servings, dietCapacityKcal]
	)
	const autoPlanDays = durationOptions.autoDays
	const hasHiddenPlanLengths = durationOptions.availableDays.length < 3

	// Guard against stale state left over from an earlier, longer list.
	const selectedDurationAvailable = durationOptions.options.find(option => option.days === planDaysSelection)?.available
	const clampedPlanDaysSelection = planDaysSelection === 'auto' || selectedDurationAvailable
		? planDaysSelection
		: 'auto'

	const effectivePlanDays = clampedPlanDaysSelection === 'auto' ? autoPlanDays : clampedPlanDaysSelection

	const handleServingsChange = useCallback((nextServings: number) => {
		const nextDurationOptions = getPlanDurationOptions(groceryItems, nextServings, dietCapacityKcal)
		if (planDaysSelection !== 'auto'
			&& !nextDurationOptions.options.find(option => option.days === planDaysSelection)?.available) {
			showToast('info', `${planDaysSelection}-day plans need more groceries or fewer servings.`)
		}
		setServings(nextServings)
	}, [groceryItems, dietCapacityKcal, planDaysSelection, showToast])

	const onItemsDetected = useCallback(async (items: string[], rawText: string) => {
		setError(null)
		setAiUnavailable(false)
		setSourceText(rawText)
		setShowConfirmation(true)
		track(Events.GROCERY_INPUT_STARTED, { item_count: items.length })
		setIsParsing(true)

		try {
			const mockPlan = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('mockPlan') : null
			if (mockPlan === '40' || mockPlan === 'fail' || mockPlan === '2') {
				setParsedItems(items.map((item, i) => ({
					id: `mock-${i}`,
					original: item,
					name: item,
					quantity: '1',
					category: 'Uncategorized',
					confidence: 100
				})))
				return
			}

			const parsed = await parseReceiptWithGemini(rawText)
			if (parsed.length > 0) {
				setParsedItems(parsed)
			} else {
				const fallbackItems = cleanGroceryList(rawText.split(/[\r\n,;]+/))
				const quantityAwareItems = fallbackItems.length > 0 ? fallbackItems : items
				setParsedItems(quantityAwareItems.map((item, i) => {
					const parsedItem = parseGroceryItem(item)
					return {
						id: `fallback-${i}`,
						original: item,
						name: parsedItem.name,
						quantity: parsedItem.quantity,
						category: 'Uncategorized',
						confidence: 50
					}
				}))
				showToast('info', 'AI parsing unavailable, using raw detection.')
			}
		} catch (err) {
			showToast('error', 'Failed to analyze receipt details.')
		} finally {
			setIsParsing(false)
		}
	}, [showToast])

	const handleConfirmItems = useCallback((confirmedItems: string[]) => {
		setGroceryItems(confirmedItems)
		setShowConfirmation(false)
		showToast('success', `Confirmed ${confirmedItems.length} items! Ready to generate.`)
	}, [showToast])

	const onItemError = useCallback((message: string) => {
		showToast('error', message)
		setGroceryItems([])
	}, [showToast])

	const handleRemoveGroceryItem = useCallback((index: number) => {
		const updatedItems = groceryItems.filter((_, itemIndex) => itemIndex !== index)
		setGroceryItems(updatedItems)
		setSourceText(updatedItems.join(', '))
	}, [groceryItems])

	const handleGenerate = useCallback(async (daysOverride?: number, estimatedMealsOverride?: number | null) => {
		// Check generation limit
		const { allowed, remaining } = checkGenerationLimit()
		if (!allowed) {
			setPricingTrigger('generation_limit')
			setPricingOpen(true)
			return
		}

		if (!groceryItems.length) {
			setError('No grocery items found.')
			showToast('error', 'No grocery items found.')
			return
		}
		if (user && readPlanDraft(user.id) && !window.confirm('Replace your unsaved plan?')) return
		setError(null)
		setAiUnavailable(false)
		if (location.pathname.startsWith('/dashboard')) setResult(null)
		setLoadingStep(0)
		const mockPlan = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('mockPlan') : null
		const nextProgressId = mockPlan === '40' || mockPlan === 'fail' || mockPlan === '2'
			? undefined
			: window.crypto.randomUUID()
		setProgressId(nextProgressId)
		if (loadingReturnTimerRef.current) clearTimeout(loadingReturnTimerRef.current)
		loadingReturnTimerRef.current = null
		gameOpenRef.current = false
		planReadyRef.current = false
		setPlanReadyForGame(false)
		setGenerationComplete(false)
		setIsLoading(true)
		let keepLoadingForGame = false

		try {
			const plan = await generateMealPlan({
				items: groceryItems,
				diet,
				sourceText,
				days: daysOverride ?? effectivePlanDays,
				servings,
				estimatedMeals: estimatedMealsOverride === undefined
					? durationOptions.estimatedMeals
					: estimatedMealsOverride,
				progressId: nextProgressId,
				onStep: (step) => setLoadingStep(current => Math.max(current, step)),
			})
			setLoadingStep(current => Math.max(current, 2))
			setGenerationComplete(true)

			// Let the "Done" step show for 2.5s before transitioning to results
			await new Promise(resolve => setTimeout(resolve, 2500))

			setResult(plan)
			if (user) {
				try {
					writePlanDraft(user.id, plan, `Your ${plan.totalDays}-Day ${plan.diet} Meal Plan`)
				} catch (draftError) {
					console.error('Failed to store generated plan draft:', draftError)
					showToast('error', 'Plan generated, but this browser could not save it as a draft.')
				}
			}

			// PLAN_GENERATED_SUCCESS is fired inside mealPlanGenerator.ts with generation metadata.

			// Increment generation count for free users AFTER successful generation
			const newRemaining = await incrementGenerationCount()

			// Show remaining generations if on free plan
			if (newRemaining === 1) {
				showToast('info', 'Meal plan ready! You have 1 free generation left.')
			} else if (newRemaining <= 0) {
				showToast('info', 'Meal plan ready! Your free generations are used.')
				setPricingTrigger('generation_limit')
				setPricingOpen(true)
			} else {
				showToast('success', 'Your meal plan is ready!')
			}
			if (gameOpenRef.current) {
				keepLoadingForGame = true
				planReadyRef.current = true
				setPlanReadyForGame(true)
			}
		} catch (e: any) {
			setGenerationComplete(true)
			gameOpenRef.current = false
			planReadyRef.current = false
			setPlanReadyForGame(false)
			if (e?.message === 'AI_UNAVAILABLE') {
				setAiUnavailable(true)
				setError(null)
			} else {
				setError(e?.message || 'Failed to generate meal plan.')
				showToast('error', e?.message || 'Failed to generate meal plan.')
			}
		} finally {
			if (!keepLoadingForGame) setIsLoading(false)
		}
	}, [diet, groceryItems, servings, showToast, sourceText, effectivePlanDays, durationOptions.estimatedMeals, checkGenerationLimit, incrementGenerationCount, user, location.pathname])

	const handleGameOpenChange = useCallback((open: boolean) => {
		gameOpenRef.current = open
		if (!open && planReadyRef.current) {
			loadingReturnTimerRef.current = setTimeout(() => {
				planReadyRef.current = false
				setPlanReadyForGame(false)
				setIsLoading(false)
				loadingReturnTimerRef.current = null
			}, 900)
		}
	}, [])

	const handleRegenerate = useCallback(() => {
		if (canGenerate) void handleGenerate()
	}, [canGenerate, handleGenerate])

	const handlePrint = useReactToPrint({
		contentRef: printRef,
		documentTitle: 'Meal Plan'
	})

	const triggerDownload = useCallback(async () => {
		if (!printRef.current) return
		try {
			const downloaded = await downloadPlanAsPDF(printRef.current, { filename: 'meal-plan.pdf', margin: 0.5 })
			showToast(downloaded ? 'success' : 'error', downloaded ? 'Downloaded PDF' : 'Failed to generate PDF')
		} catch (err) {
			console.error('PDF Generation Error:', err)
			showToast('error', 'Failed to generate PDF')
		}
	}, [showToast])

	const handleBackToEditor = () => {
		setResult(null)
		setGroceryItems([])
		setSourceText('')
		setError(null)
		setAiUnavailable(false)
		navigate('/')
		window.scrollTo({ top: 0, behavior: 'smooth' })
	}

	const resetDashboardGenerator = useCallback(() => {
		setResult(null)
		setGroceryItems([])
		setSourceText('')
		setError(null)
		setAiUnavailable(false)
	}, [])

	const showFooter = location.pathname === '/' || /^\/(?:blog|privacy|terms)(?:\/|$)/.test(location.pathname)

	return (
		<div className="min-h-full flex flex-col">
			<ToastContainer toasts={toasts} onDismiss={dismissToast} />

			<AuthModal isOpen={authOpen} onClose={() => setAuthOpen(false)} />
			<ProfileModal isOpen={profileOpen} onClose={() => setProfileOpen(false)} />
			<PricingModal isOpen={pricingOpen} onClose={() => setPricingOpen(false)} pricingTrigger={pricingTrigger} onRequireAuth={handleRequireAuthForCheckout} />

			<ReceiptConfirmation
				isOpen={showConfirmation}
				isParsing={isParsing}
				parsedItems={parsedItems}
				onConfirm={handleConfirmItems}
				onCancel={() => setShowConfirmation(false)}
				dashboardMode={location.pathname.startsWith('/dashboard')}
			/>

{!location.pathname.startsWith("/dashboard") && !location.pathname.startsWith("/recipe") && !location.pathname.startsWith("/plan") && !isLoading && !result && !showConfirmation && !isParsing && !authOpen && !pricingOpen && (
				<Header onAuthClick={() => setAuthOpen(true)} onOpenProfile={() => setProfileOpen(true)} />
			)}

			<Routes>
				<Route path="/" element={
					<>
						<Seo
							title="Edible. Turn Groceries Into Meal Plans Instantly"
							description="Stop guessing what to cook. Edible turns whatever's in your kitchen into a complete weekly meal plan instantly, so dinner never stumps you again."
							path="/"
						/>
						<JsonLd data={ORGANIZATION_SCHEMA} />
						{(!result || isLoading) && (
							<div className="flex-1">
								<div className="max-w-5xl mx-auto px-4 py-8 md:py-12">
									<div className={`transition-all duration-700 ${isLoading ? 'opacity-40 blur-[1px]' : ''}`}>
										<HeroSection />
									</div>
									
									<div id="upload-section" className={`mb-6 overflow-hidden relative transition-all duration-500 ${isLoading ? 'p-0' : 'p-5 md:p-8 card border-purple-100/50'}`}>
										<AnimatePresence mode="wait">
											{isLoading ? (
												<motion.div
													key="loading"
													initial={{ opacity: 0, scale: 0.95 }}
													animate={{ opacity: 1, scale: 1 }}
													exit={{ opacity: 0 }}
													transition={{ duration: 0.4 }}
													className="py-4 md:py-8"
												>
													<Loading
														step={loadingStep}
														progressId={progressId}
														allowPlayWhileWaiting
														planReady={planReadyForGame}
														generationComplete={generationComplete}
														onGameOpenChange={handleGameOpenChange}
													/>
												</motion.div>
											) : !canGenerateMore ? (
												<motion.div
													key="locked"
													initial={{ opacity: 0 }}
													animate={{ opacity: 1 }}
													exit={{ opacity: 0, y: -20 }}
													transition={{ duration: 0.3 }}
													className="text-center py-12 px-4"
												>
													<div className="w-16 h-16 bg-purple-100 rounded-2xl flex items-center justify-center mx-auto mb-4">
														<Lock className="w-7 h-7 text-purple-600" />
													</div>
													<h3 className="text-xl font-black text-gray-900 mb-2">You've used your free meal plan</h3>
													<p className="text-gray-500 mb-6 max-w-sm mx-auto">
														Continue to checkout to keep turning your groceries into meal plans.
													</p>
													<button
														onClick={() => { setPricingTrigger('generation_limit'); setPricingOpen(true) }}
														className="px-6 py-3 bg-purple-600 text-white rounded-lg font-semibold hover:bg-purple-700 transition-all"
													>
														Continue to Checkout
													</button>
												</motion.div>
											) : (
												<motion.div
													key="form"
													initial={{ opacity: 0 }}
													animate={{ opacity: 1 }}
													exit={{ opacity: 0, y: -20 }}
													transition={{ duration: 0.3 }}
													className="grid gap-8"
												>
													<UploadArea onItemsDetected={onItemsDetected} onError={onItemError} disabled={isLoading} />
													<GroceryReviewList
														items={groceryItems}
														onRemoveItem={handleRemoveGroceryItem}
														className="mt-1"
													/>
													<div className="border-t pt-8">
														<DietSelector value={diet} onChange={setDiet} disabled={isLoading} />
													</div>
													<div className="border-t pt-6">
														<div className="mb-6">
															<div className="mb-4">
																<h2 className="text-lg md:text-2xl font-bold text-gray-900 mb-1.5">
																	Select your plan duration
																</h2>
																<p className="text-sm text-gray-500 font-medium">
																	Choose how long you want your meal plan to last
																</p>
															</div>
															<div className="grid w-full min-w-0 grid-cols-1 gap-3 max-w-2xl sm:grid-cols-2">
																<div className="min-w-0">
																	<label htmlFor="plan-duration" className="block text-xs font-bold text-gray-500 mb-1.5">Plan length</label>
																	<select
																		id="plan-duration"
																		className="w-full min-w-0 px-3.5 py-2.5 rounded-xl border-2 border-gray-200 text-sm font-semibold text-gray-900 bg-gray-50/50 hover:bg-gray-50 focus:outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-200/50 transition-all cursor-pointer"
																		value={clampedPlanDaysSelection}
																		onChange={(e) => setPlanDaysSelection(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}
																	>
																		<option value="auto">{capacity.isEstimating ? 'Auto' : `Auto (up to ${autoPlanDays} days)`}</option>
																		{durationOptions.options.map(({ days, available }) => (
																			<option key={days} value={days} disabled={!available}>
																				{days} days{available ? '' : ' — unavailable'}
																			</option>
																		))}
																	</select>
																	{hasHiddenPlanLengths && (
																		<p className="text-xs text-gray-400 font-medium leading-relaxed mt-1.5">
																			Greyed-out durations need more groceries or fewer servings
																		</p>
																	)}
																</div>
																<div className="min-w-0">
																	<label htmlFor="plan-servings" className="block text-xs font-bold text-gray-500 mb-1.5">Servings</label>
																	<select
																		id="plan-servings"
																		className="w-full min-w-0 px-3.5 py-2.5 rounded-xl border-2 border-gray-200 text-sm font-semibold text-gray-900 bg-gray-50/50 hover:bg-gray-50 focus:outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-200/50 transition-all cursor-pointer"
																		value={servings}
																		onChange={(e) => handleServingsChange(Number(e.target.value))}
																		disabled={isLoading}
																	>
																		{[1, 2, 3, 4, 5, 6].map((count) => (
																			<option key={count} value={count}>{count}</option>
																		))}
																	</select>
																	<p className="text-xs text-gray-400 font-medium mt-1.5">Applies to every meal</p>
																</div>
															</div>
														</div>
														<button
															className={`px-6 py-3 rounded-lg font-semibold transition-all ${canGenerate && !isLoading ? 'bg-purple-600 text-white hover:bg-purple-700' : 'bg-purple-600/50 text-white cursor-not-allowed'}`}
															disabled={!canGenerate || isLoading}
															onClick={() => { track(Events.GENERATE_PLAN_CLICKED, { retry: false, item_count: groceryItems.length, diet }); handleGenerate() }}
														>
															Generate Plan
														</button>
													</div>
												</motion.div>
											)}
										</AnimatePresence>
									</div>
									
									{error && !isLoading && <div className="p-4 text-red-700 bg-red-50 rounded-lg">{error}</div>}

									{aiUnavailable && !isLoading && (
										<motion.div
											initial={{ opacity: 0, scale: 0.95 }}
											animate={{ opacity: 1, scale: 1 }}
											className="p-8 bg-white border border-purple-100 rounded-3xl text-center shadow-xl shadow-purple-500/5 max-w-lg mx-auto"
										>
											<motion.img 
												src={logo} 
												alt="Edible" 
												className="w-16 h-16 mb-6 mx-auto object-contain"
												animate={{ scale: [1, 1.05, 1] }}
												transition={{ duration: 3, repeat: Infinity, ease: "easeInOut" }}
											/>
											<h3 className="text-2xl font-black text-gray-900 mb-2">Edible is taking a breather</h3>
											<p className="text-gray-600 mb-8 leading-relaxed">
												Edible is experiencing high demand right now. This usually fixes itself in a few seconds, give it another try!
											</p>
											<button
												onClick={() => { track(Events.GENERATE_PLAN_CLICKED, { retry: true, item_count: groceryItems.length, diet }); handleGenerate() }}
												className="w-full sm:w-auto px-8 py-4 bg-purple-600 hover:bg-purple-700 active:scale-95 text-white font-bold rounded-2xl transition-all shadow-lg shadow-purple-200 flex items-center justify-center gap-2 group mx-auto"
											>
												Try Again
												<ArrowUpRight className="w-5 h-5 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
											</button>
										</motion.div>
									)}
								</div>
								
								<div className={`transition-all duration-700 ${isLoading ? 'opacity-20 blur-[2px] pointer-events-none' : ''}`}>
									<HowItWorksSticky />
									<DemoVideo />
									<ComparisonSection />
									<Testimonials />
									<PricingSection onAuthRequired={() => setAuthOpen(true)} />
									<FinalCTA onCTAClick={handleBackToEditor} />
									<FAQ />
								</div>
							</div>
						)}

						{result && !isLoading && (
							<div className="flex-1 max-w-5xl mx-auto px-4 py-8 md:py-12">
								<Results
									result={result}
									onDownload={triggerDownload}
									onRegenerate={handleRegenerate}
									setAuthOpen={setAuthOpen}
									showToast={showToast}
									onUpgradeRequired={(trigger) => {
										setPricingTrigger(trigger)
										setPricingOpen(true)
									}}
									ref={printRef}
								/>
								{!user && (
								<div className="mt-4 flex items-center gap-4 px-6 py-4 bg-white border border-gray-200 rounded-2xl hover:shadow-md hover:border-gray-300 transition-all duration-200">
									<div className="flex items-center gap-3 flex-1">
										<div className="flex-shrink-0 w-10 h-10 flex items-center justify-center bg-purple-100 rounded-full">
											<Lock className="w-5 h-5 text-purple-600" />
										</div>
										<div>
											<p className="text-sm font-semibold text-gray-900">
												Love this meal plan?
											</p>
											<p className="text-xs text-gray-600">
												Sign in to save it to your account
											</p>
										</div>
									</div>
									<button
										onClick={() => setAuthOpen(true)}
										className="ml-auto text-sm font-semibold text-white bg-purple-600 hover:bg-purple-700 px-5 py-2 rounded-lg transition-colors whitespace-nowrap flex-shrink-0"
										>
											Sign in
										</button>
									</div>
								)}
								<div className="text-center mt-8">
									<button onClick={handleBackToEditor} className="text-purple-600 font-semibold hover:underline">
										← Create Another Plan
									</button>
								</div>
							</div>
						)}
					</>
				} />
				<Route path="/recipe/:dayIndex/:mealType" element={
					<ErrorBoundary
						onError={(error, info) => console.error('[RecipeView] Critical Error:', error, info)}
						fallback={(error, reset) => <RecipeErrorFallback reset={reset} />}
					>
						<RecipeWrapper result={result} showToast={showToast} />
					</ErrorBoundary>
				} />
			<Route path="/dashboard" element={
				<EdibleDashboard
					diet={diet}
					onDietChange={setDiet}
					servings={servings}
					onServingsChange={setServings}
					groceryItems={groceryItems}
					onItemsDetected={onItemsDetected}
					onItemError={onItemError}
					onRemoveItem={handleRemoveGroceryItem}
					isLoading={isLoading}
					isParsing={isParsing}
					loadingStep={loadingStep}
					progressId={progressId}
					planReady={planReadyForGame}
					generationComplete={generationComplete}
					onGameOpenChange={handleGameOpenChange}
					error={error}
					aiUnavailable={aiUnavailable}
					canGenerateMore={canGenerateMore}
					result={result}
					onGenerate={(days, estimatedMeals) => {
						track(Events.GENERATE_PLAN_CLICKED, { retry: false, item_count: groceryItems.length, diet, source: 'dashboard' })
						void handleGenerate(days, estimatedMeals)
					}}
					onReset={resetDashboardGenerator}
					onDownload={triggerDownload}
					setAuthOpen={setAuthOpen}
					showToast={showToast}
					onUpgradeRequired={(trigger) => {
						setPricingTrigger(trigger)
						setPricingOpen(true)
					}}
					resultRef={printRef}
				/>
			} />
			<Route path="/payment-success" element={<PaymentSuccess />} />
			<Route path="/privacy" element={<Privacy />} />
			<Route path="/terms" element={<Terms />} />
			<Route path="/pricing" element={<PricingPage />} />
			<Route path="/how-it-works" element={<HowItWorksPage />} />
			<Route path="/faq" element={<FAQPage />} />
			<Route path="/blog/best-meal-planning-apps" element={<BestMealPlanningApps />} />
			<Route path="/blog/healthy-grocery-list" element={<HealthyGroceryList />} />
			<Route path="/blog/anylist-alternative" element={<AnyListAlternative />} />
			<Route path="/blog" element={<Blog />} />
			<Route path="/plan/:id" element={<SharedPlan />} />
			</Routes>

			{showFooter && <Footer />}
		</div>
	)
}

function AppContent() {
	const location = useLocation()
	if (import.meta.env.DEV && location.pathname === '/dev/game') {
		const DevGamePage = lazy(() => import('./pages/DevGamePage'))
		return (
			<Suspense fallback={null}>
				<DevGamePage />
			</Suspense>
		)
	}
	return <MainContent />
}

function RecipeErrorFallback({ reset }: { reset: () => void }) {
	const navigate = useNavigate()

	return (
		<div className="flex-1 flex flex-col items-center justify-center py-20 px-4 text-center">
			<div className="w-20 h-20 bg-red-100 rounded-full flex items-center justify-center mb-6">
				<AlertCircle className="w-10 h-10 text-red-600" />
			</div>
			<h2 className="text-3xl font-black text-gray-900 mb-4">Oops! This recipe couldn't be loaded.</h2>
			<p className="text-gray-500 mb-8 max-w-md">
				We encountered an unexpected error while preparing your recipe details. Don't worry, your meal plan is still safe.
			</p>
			<div className="flex gap-4">
				<button
					onClick={() => {
						reset()
						navigate('/dashboard')
					}}
					className="px-6 py-3 bg-purple-600 text-white rounded-xl font-bold hover:bg-purple-700 transition-all flex items-center gap-2"
				>
					<ArrowLeft className="w-5 h-5" />
					Back to Dashboard
				</button>
			</div>
		</div>
	)
}

function RecipeWrapper({ result, showToast }: {
	result: MealPlanResult | null,
	showToast: (type: ToastKind, message: string) => void
}) {
	const { dayIndex, mealType } = useParams<{ dayIndex: string, mealType: string }>()
	const location = useLocation()
	const navigate = useNavigate()

	const handleBack = () => {
		const idx = (window.history.state as { idx?: number } | null)?.idx
		const canGoBack = typeof idx === 'number' ? idx > 0 : window.history.length > 1
		try {
			if (canGoBack) {
				navigate(-1)
			} else {
				const returnTo = location.state?.returnTo
				navigate(typeof returnTo === 'string' && returnTo.startsWith('/dashboard') ? returnTo : '/dashboard', { replace: true })
			}
		} catch (e) {
			console.error('[Back] ERROR in navigate:', e)
			navigate('/dashboard')
		}
	}

	const parsedDayIndex = useMemo(() => parseInt(dayIndex || '0'), [dayIndex])
	const isValidMealType = mealType === 'Breakfast' || mealType === 'Lunch' || mealType === 'Dinner'

	// Get meal from location state (preferred) or result
	const meal = useMemo(() => {
		if (location.state?.meal) return location.state.meal
		if (!result || !isValidMealType) return null
		if (parsedDayIndex < 0 || parsedDayIndex >= result.days.length) return null
		return result.days[parsedDayIndex]?.[mealType as 'Breakfast' | 'Lunch' | 'Dinner'] ?? null
	}, [location.state?.meal, result, parsedDayIndex, mealType, isValidMealType])

	useEffect(() => {
		if (meal) track(Events.RECIPE_VIEWED, { title: meal.title, meal_type: mealType })
	}, [meal, mealType])

	// If the meal is missing and we don't even have a result, it might be a direct link
	// We'll let RecipeDetail show the skeleton while it "loads" if we want, 
	// or show an error if it's definitely an invalid request.
	const isInvalidRequest = !location.state?.meal && (!isValidMealType || (result && (
		parsedDayIndex < 0
		|| parsedDayIndex >= result.days.length
		|| !result.days[parsedDayIndex]?.[mealType as 'Breakfast' | 'Lunch' | 'Dinner']
	)))

	if (isInvalidRequest) {
		return (
			<div className="flex-1 flex flex-col items-center justify-center py-32 px-4 text-center">
				<div className="w-20 h-20 bg-amber-50 rounded-full flex items-center justify-center mb-6">
					<AlertCircle className="w-10 h-10 text-amber-500" />
				</div>
				<h2 className="text-3xl font-black text-gray-900 mb-4">Invalid Recipe Link</h2>
				<p className="text-gray-500 mb-8 max-w-md">
					We couldn't find the recipe you're looking for. This can happen if the link is outdated or incorrect.
				</p>
				<button
					onClick={() => navigate('/dashboard')}
					className="px-6 py-3 bg-purple-600 text-white rounded-xl font-bold hover:bg-purple-700 transition-all"
				>
					Back to Home
				</button>
			</div>
		)
	}

	return (
		<RecipeDetail
			meal={meal}
			mealType={(mealType as any) || 'Breakfast'}
			dayName={`Day ${parsedDayIndex + 1}`}
			onBack={handleBack}
			backLabel="Back"
			showToast={showToast}
		/>
	)
}

export default function App() {
	return (
		<ErrorBoundary onError={(error) => console.error('[App] Error:', error)}>
			<Router>
				<AppContent />
			</Router>
		</ErrorBoundary>
	)
}
