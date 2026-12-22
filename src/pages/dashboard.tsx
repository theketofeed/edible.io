import { useState, useEffect, useRef } from "react"
import { useNavigate, useLocation, useSearchParams } from "react-router-dom"
import {
  LayoutDashboard, Calendar, BookmarkCheck, Heart, Sparkles,
  User, LogOut, ChevronRight, Plus, Search, Bell, Trash2,
  Clock, UtensilsCrossed, X, Flame, ArrowUpRight,
  ClipboardList, CalendarDays, Utensils,
  Sunrise, Sun, Moon,
  Scale, Leaf, Dumbbell, Wheat, Sprout, Salad,
  Camera, PencilLine, Share2, MoreHorizontal, Check
} from "lucide-react"
import logo from "../assets/favicon.png"
import { useAuth } from "../context/AuthContext"
import { getUserMealPlans, getProfile, deleteMealPlan, getUserSavedRecipes, updateMealPlan, setMealPlanPublic, getDismissedNotifications, setDismissedNotifications } from "../lib/db"
import { fetchMealImage } from "../lib/mealImages"
import type { DietType, MealPlanResult, Meal, SavedRecipe } from "../utils/types"
import PlanBadge from "../components/PlanBadge"
import PricingModal from '../components/PricingModal'
import { usePlan } from '../hooks/usePlan'
import { track, Events } from '../lib/analytics'
import { countMeals, pickPlanPhotos, resizeForCard } from "../lib/planCover"
import { getPlanDayIndex, getPlanDaysRemaining, isPlanActive } from "../lib/savedPlan"
import { clearPlanDraft, getPlanDraftKey, PLAN_DRAFT_CHANGE_EVENT, PLAN_DRAFT_MAX_AGE_MS, readPlanDraft } from "../lib/planDraft"
import type { PlanDraft } from "../lib/planDraft"
import { saveGeneratedMealPlan } from "../lib/planPersistence"
import { cleanMealTitle } from "../lib/mealTitle"
import SavedPlanPage from "./SavedPlanPage"
import UploadArea from "../components/UploadArea"
import Results from "../components/Results"
import Loading from "../components/Loading"
import GroceryReviewList from "../components/GroceryReviewList"
import { getDietFilteredTotalKcal, getPlanDurationOptions, usePlanCapacity } from "../lib/planDuration"

const C = {
  white: "#FFFFFF",
  sideBdr: "#EDEBE7",
  // Match homepage CTA lavender
  accent: "#C6A0F6",
  accentDark: "#B58DF5",
  // Primary lavender accent (matches homepage "Try Edible for Free")
  purple: "#C6A0F6",
  bg: "#F5F3EF",
  cardBdr: "#EDE9E2",
  txt: "#111827",
  muted: "#6B7280",
  faint: "#9CA3AF",
  green: "#10b981",
  red: "#ef4444",
}

type DietKey = "All" | "Balanced" | "Keto" | "Vegan" | "High-Protein" | "Mediterranean" | "Vegetarian" | "Paleo" | "Low-Carb"
type UserData = { name: string; email: string; joined: string; avatarUrl?: string }
const DEFAULT_USER_DATA: UserData = { name: "User", email: "user@edible.pro", joined: "2026" }

// Dashboard data is fetched from Supabase on mount. Navigating /dashboard -> /recipe -> /dashboard
// remounts this page, which re-fires every fetch and reads as a full page reload. Cache fetched data
// per user (module-level, session lifetime) and re-render it instantly on revisit while refetching in
// the background, so returning never flashes spinners from scratch.
interface DashboardCacheEntry {
  userData: UserData | null
  plans: Plan[] | null
  savedRecipes: SavedRecipe[] | null
}
const dashboardCache: Record<string, DashboardCacheEntry> = {}
const DIET: Record<DietKey, { icon: React.ElementType; col: string; bg: string }> = {
  All: { icon: Sparkles, col: C.purple, bg: "#F5F3FF" },
  Balanced: { icon: Scale, col: "#16a34a", bg: "#F0FDF4" },
  Keto: { icon: Flame, col: "#b45309", bg: "#FEFCE8" },
  Vegan: { icon: Leaf, col: "#047857", bg: "#ECFDF5" },
  "High-Protein": { icon: Dumbbell, col: "#dc2626", bg: "#FEF2F2" },
  Mediterranean: { icon: Wheat, col: "#1d4ed8", bg: "#EFF6FF" },
  Vegetarian: { icon: Sprout, col: "#15803d", bg: "#F0FDF4" },
  Paleo: { icon: UtensilsCrossed, col: "#c2410c", bg: "#FFF7ED" },
  "Low-Carb": { icon: Salad, col: "#0ea5e9", bg: "#E0F2FE" },
}

type MealSlot = { name: string; cal: number; imageUrl?: string; rawMeal?: Meal }
type PlanDay = { day: string; B: MealSlot; L: MealSlot; D: MealSlot }
type Plan = { id: string; title: string; diet: DietKey; date: string; createdAt?: string; activatedAt: string; days: PlanDay[]; planData: unknown }
type StoredMealPlan = { id: string; title: string; plan_data?: any; activated_at?: string | null; created_at?: string | null }

type Recipe = { id: string; title: string; type: string; time: number; cal: number; rawMeal?: Meal }

function transformMealPlan(mp: StoredMealPlan): Plan {
  const rawDays: any[] = mp.plan_data?.days || []
  const days: PlanDay[] = rawDays.map((d: any) => ({
    day: d.day || 'Day',
    B: { name: d.Breakfast?.title || d.B?.name || 'N/A', cal: d.Breakfast?.nutrition?.calories || d.B?.cal || 0, imageUrl: d.Breakfast?.imageUrl || d.B?.imageUrl, rawMeal: d.Breakfast || d.B?.rawMeal },
    L: { name: d.Lunch?.title || d.L?.name || 'N/A', cal: d.Lunch?.nutrition?.calories || d.L?.cal || 0, imageUrl: d.Lunch?.imageUrl || d.L?.imageUrl, rawMeal: d.Lunch || d.L?.rawMeal },
    D: { name: d.Dinner?.title || d.D?.name || 'N/A', cal: d.Dinner?.nutrition?.calories || d.D?.cal || 0, imageUrl: d.Dinner?.imageUrl || d.D?.imageUrl, rawMeal: d.Dinner || d.D?.rawMeal },
  }))
  return {
    id: mp.id,
    title: mp.title,
    diet: (mp.plan_data?.diet || 'Balanced') as DietKey,
    date: mp.created_at || new Date().toISOString(),
    createdAt: mp.created_at || undefined,
    activatedAt: mp.activated_at || mp.created_at || new Date().toISOString(),
    days,
    planData: mp.plan_data,
  }
}

function PlanPhotoMosaic({ planData, fallbackPhotos = [] }: { planData: unknown; fallbackPhotos?: string[] }) {
  const [failedPhotos, setFailedPhotos] = useState<Set<string>>(() => new Set())
  const planPhotos = pickPlanPhotos(planData)
  const availablePhotos = [...planPhotos, ...fallbackPhotos].filter(photo => !failedPhotos.has(photo)).slice(0, 4)
  const photos = fallbackPhotos.length > 0 && availablePhotos.length > 0
    ? [...availablePhotos, ...Array.from({ length: 4 - availablePhotos.length }, () => availablePhotos[0])]
    : availablePhotos
  const handleImageError = (photo: string) => {
    setFailedPhotos(previous => {
      if (previous.has(photo)) return previous
      return new Set(previous).add(photo)
    })
  }
  const imageStyle = { width: "100%", height: "100%", display: "block", objectFit: "cover" as const, objectPosition: "center 40%" }

  if (photos.length === 4) {
    return (
      <div style={{ width: "100%", height: "100%", display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gridTemplateRows: "repeat(2, 1fr)", gap: 2 }}>
        {photos.map((photo, index) => (
          <div key={`${photo}-${index}`} style={{ minWidth: 0, minHeight: 0, overflow: "hidden", background: "linear-gradient(135deg, #F5EDFF, #FDF7F0)" }}>
            <img src={resizeForCard(photo)} alt="" aria-hidden="true" loading="lazy" decoding="async"
              onError={() => handleImageError(photo)} style={imageStyle} />
          </div>
        ))}
      </div>
    )
  }

  if (photos.length > 0) {
    return (
      <div style={{ width: "100%", height: "100%", background: "linear-gradient(135deg, #F5EDFF, #FDF7F0)" }}>
        <img src={resizeForCard(photos[0])} alt="" aria-hidden="true" loading="lazy" decoding="async"
          onError={() => handleImageError(photos[0])} style={imageStyle} />
      </div>
    )
  }

  return (
    <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "linear-gradient(135deg, #F5EDFF, #FDF7F0)" }}>
      <UtensilsCrossed size={38} aria-hidden="true" style={{ color: C.accent, opacity: 0.7 }} />
    </div>
  )
}
const DRAFT_PHOTO_FALLBACKS = [
  "https://images.unsplash.com/photo-1533089860892-a7c6f0a88666?w=200&h=200&fit=crop",
  "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=200&h=200&fit=crop",
  "https://images.unsplash.com/photo-1546093610-5f52e8aa3efc?w=200&h=200&fit=crop",
  "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=200&h=200&fit=crop",
]
type CustomMeal = { id: string; name: string; type: string; cal: number; time: number; rawMeal?: Meal }

// Helper: extract unique recipes from user's saved plans
function extractRecipesFromPlans(plans: Plan[]): Recipe[] {
  const seen = new Set<string>()
  const recipes: Recipe[] = []
  let idx = 0
  for (const plan of plans) {
    for (const day of plan.days) {
      for (const [type, slot] of [["Breakfast", day.B], ["Lunch", day.L], ["Dinner", day.D]] as [string, MealSlot][]) {
        const key = slot.name.toLowerCase()
        if (!seen.has(key) && slot.name !== "N/A") {
          seen.add(key)
          recipes.push({ id: `r${idx++}`, title: slot.name, type, time: slot.rawMeal?.totalTime || 0, cal: slot.cal, rawMeal: slot.rawMeal })
        }
      }
    }
  }
  return recipes
}

function loadCustomMeals(planId: string, dayIdx: number): CustomMeal[] {
  try {
    const raw = localStorage.getItem(`edible_custom_meals_${planId}_${dayIdx}`)
    return raw ? JSON.parse(raw) : []
  } catch { return [] }
}

function persistCustomMeals(planId: string, dayIdx: number, meals: CustomMeal[]): void {
  try {
    localStorage.setItem(`edible_custom_meals_${planId}_${dayIdx}`, JSON.stringify(meals))
  } catch {}
}

// Helper: calculate macros from a list of meals
function calcMacros(meals: { rawMeal?: Meal }[]) {
  const res = { p: 0, c: 0, f: 0 }
  meals.forEach(m => {
    const n = m.rawMeal?.nutrition
    if (n) {
      res.p += n.protein || 0
      res.c += n.carbs || 0
      res.f += n.fat || 0
    }
  })
  return res
}

// Helper: build planner data from a specific plan
type PlannerMeal = { type: string; name: string; cal: number; time: number; imageUrl?: string; rawMeal?: Meal }

function buildPlannerFromPlans(plans: Plan[], selectedId?: string | null): Record<number, PlannerMeal[]> {
  if (plans.length === 0) return { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] }
  const plan = selectedId ? (plans.find(p => p.id === selectedId) || plans[0]) : plans[0]
  const planner: Record<number, PlannerMeal[]> = {}
  for (let i = 0; i < 7; i++) {
    if (i < plan.days.length) {
      const d = plan.days[i]
      planner[i] = [
        { type: "Breakfast", name: d.B.name, cal: d.B.cal, time: d.B.rawMeal?.totalTime || 0, imageUrl: d.B.imageUrl || d.B.rawMeal?.imageUrl, rawMeal: d.B.rawMeal },
        ...(d.L.name !== 'N/A' ? [{ type: "Lunch", name: d.L.name, cal: d.L.cal, time: d.L.rawMeal?.totalTime || 0, imageUrl: d.L.imageUrl || d.L.rawMeal?.imageUrl, rawMeal: d.L.rawMeal }] : []),
        ...(d.D.name !== 'N/A' ? [{ type: "Dinner", name: d.D.name, cal: d.D.cal, time: d.D.rawMeal?.totalTime || 0, imageUrl: d.D.imageUrl || d.D.rawMeal?.imageUrl, rawMeal: d.D.rawMeal }] : []),
      ]
    } else {
      planner[i] = []
    }
  }
  return planner
}

// Helper: avatar component used in sidebar, top bar, and profile
function UserAvatar({ userData, size = 30, fontSize = 12 }: { userData: UserData; size?: number; fontSize?: number }) {
  const avatarUrl = userData.avatarUrl || `https://api.dicebear.com/7.x/notionists/svg?seed=${encodeURIComponent(userData.name || userData.email || 'guest')}`
  return (
    <img
      src={avatarUrl}
      alt={userData.name}
      style={{ 
        width: size, height: size, borderRadius: size * 0.3, 
        objectFit: "cover", flexShrink: 0,
        background: C.white, border: `1px solid ${C.cardBdr}`
      }}
    />
  )
}

// Helper: Meal Image component — uses stored imageUrl when available, otherwise fetches
function MealImage({ name, type, size = 42, imageUrl: storedUrl }: { name: string; type: string; size?: number; imageUrl?: string }) {
  const [fetchedUrl, setFetchedUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(!storedUrl)

  const img = storedUrl || fetchedUrl

  useEffect(() => {
    if (storedUrl) return
    let active = true
    setLoading(true)
    fetchMealImage(name).then(url => {
      if (active) {
        setFetchedUrl(url)
        setLoading(false)
      }
    })
    return () => { active = false }
  }, [name, storedUrl])

  const MealIcon = MICON[type] || Sunrise

  return (
    <div style={{
      width: size, height: size, borderRadius: 11, background: img ? "transparent" : (MBG[type] || "#F3F4F6"),
      display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, overflow: "hidden",
      position: "relative"
    }}>
      {loading ? (
        <div className="animate-shimmer" style={{ position: "absolute", inset: 0, background: "rgba(255,255,255,0.2)" }} />
      ) : img ? (
        <img src={img} alt={name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      ) : (
        <MealIcon size={size * 0.48} style={{ color: "white" }} />
      )}
    </div>
  )
}

const getDates = (startDate: Date) => {
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(startDate)
    d.setDate(startDate.getDate() + i)
    return d.getDate()
  })
}
const getToday = (startDate?: Date) => {
  if (!startDate) return 0
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const start = new Date(startDate)
  start.setHours(0, 0, 0, 0)
  const diffDays = Math.floor((today.getTime() - start.getTime()) / (1000 * 60 * 60 * 24))
  if (diffDays < 0 || diffDays > 6) return 0 // outside plan range, default to day 0
  return diffDays
}

function isPlanExpired(plan: Plan): boolean {
  return getPlanDayIndex(plan) >= plan.days.length
}

const MBG: Record<string, string> = {
  Breakfast: "#FEF3C7",
  Lunch: "#D1FAE5",
  // Keep dinner accent within the lavender family
  Dinner: "#F5F3FF"
}
const MCOL: Record<string, string> = { Breakfast: "#92400E", Lunch: "#065F46", Dinner: C.purple }
const MICON: Record<string, React.ElementType> = { Breakfast: Sunrise, Lunch: Sun, Dinner: Moon }


function NotificationBell({ plans, onNav, onUpgrade, selectedPlanId }: { 
  plans: Plan[]
  onNav: (id: NavId) => void
  onUpgrade: (trigger: string) => void 
  selectedPlanId: string | null
}) {
  const [open, setOpen] = useState(false)
  const [dismissedIds, setDismissedIds] = useState<string[]>([])
  const bellRef = useRef<HTMLDivElement>(null)
  const { plan, generationsUsed, generationsRemaining, FREE_GENERATION_LIMIT, maxSavedPlans } = usePlan()
  const isPro = plan === 'pro' || plan === 'founding'

  // Load dismissed notification ids from Supabase on mount
  useEffect(() => {
    getDismissedNotifications().then(setDismissedIds).catch(() => {})
  }, [])

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    if (open) document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [open])

  const selectedPlan = plans.find(p => p.id === selectedPlanId) || plans[0] || null
  const planStartDate = selectedPlan?.activatedAt ? new Date(selectedPlan.activatedAt) : null

  // Compute day index within current plan — no longer clamped to 0-6, reflects true elapsed days
  const planDayIdx = planStartDate ? (() => {
    const today = new Date(); today.setHours(0,0,0,0)
    const start = new Date(planStartDate); start.setHours(0,0,0,0)
    return Math.floor((today.getTime() - start.getTime()) / 86400000)
  })() : -1

  const planExpired = selectedPlan ? isPlanExpired(selectedPlan) : false
  const planLength = selectedPlan?.days.length || 7

  type Nudge = { id: string; icon: string; title: string; body: string; action?: { label: string; nav: NavId }; urgent?: boolean }

  const nudges: Nudge[] = []

  // 1. Plan expired — accurate message, only shows once, no more stale "days left"
  if (selectedPlan && planExpired) {
    nudges.push({
      id: `plan_expired_${selectedPlan.id}`,
      icon: '📭',
      title: 'Meal plan expired',
      body: 'Your meal plan has finished. Generate a new one to keep going.',
      action: { label: 'Generate new plan', nav: 'generate' },
      urgent: true,
    })
  }
  // 2. Plan expiring soon (last 2 days of whatever length this plan actually is)
  else if (planStartDate && planDayIdx >= planLength - 2 && planDayIdx < planLength) {
    const daysLeft = planLength - 1 - planDayIdx
    nudges.push({
      id: 'plan_expiring',
      icon: '📅',
      title: 'Plan ending soon',
      body: daysLeft === 0 ? 'Your current meal plan ends today.' : `Your meal plan ends in ${daysLeft} day${daysLeft > 1 ? 's' : ''}.`,
      action: { label: 'Generate new plan', nav: 'generate' },
      urgent: true,
    })
  }

  // 3. Generation limit warning (used 3 of 4)
  if (!isPro && generationsUsed >= FREE_GENERATION_LIMIT - 1 && generationsRemaining > 0) {
    nudges.push({
      id: 'gen_limit',
      icon: '⚡',
      title: '1 generation left',
      body: "You've used 1 free generation. You have 1 free plan left.",
      action: { label: 'Upgrade to Pro', nav: 'generate' },
      urgent: true,
    })
  }

  // 4. Generations used up
  if (!isPro && generationsRemaining === 0) {
    nudges.push({
      id: 'gen_limit_full',
      icon: '🚫',
      title: 'Generation limit reached',
      body: "You've used both free generations. Continue to checkout for unlimited plans.",
      action: { label: 'Upgrade to Pro', nav: 'generate' },
      urgent: true,
    })
  }

  // 5. Saved plans limit warning (3 of 4)
  if (!isPro && plans.length >= maxSavedPlans - 1 && plans.length < maxSavedPlans) {
    nudges.push({
      id: 'plans_limit',
      icon: '📋',
      title: '1 plan slot left',
      body: `You've saved ${plans.length} of ${maxSavedPlans} free plan slots.`,
      action: { label: 'Upgrade to Pro', nav: 'plans' },
    })
  }

  // 6. No active plan — new user or all plans expired
  if (plans.length === 0) {
    nudges.push({
      id: 'no_plan',
      icon: '✨',
      title: 'No meal plan yet',
      body: 'Upload a grocery receipt and get a full week of meals in seconds.',
      action: { label: 'Generate your first plan', nav: 'generate' },
    })
  }

  // 7. Today's calorie summary (only if plan is active and has today's meals)
  if (selectedPlan && !planExpired && planDayIdx >= 0) {
    const planner = buildPlannerFromPlans(plans, selectedPlan?.id)
    const todayMeals = planner[planDayIdx] || []
    const consumed = todayMeals.reduce((a, m) => a + m.cal, 0)
    if (consumed > 0) {
      const macros = calcMacros(todayMeals)
      const macroSummary = `${macros.p}g protein · ${macros.c}g carbs · ${macros.f}g fat`
      nudges.push({
        id: 'calories',
        icon: '🔥',
        title: `${consumed} kcal planned today`,
        body: `Across ${todayMeals.length} meal${todayMeals.length !== 1 ? 's' : ''}, ${macroSummary}.`,
      })
    }
  }

  // 8. Milestone — first plan saved
  if (plans.length === 1) {
    nudges.push({
      id: 'milestone_first',
      icon: '🎉',
      title: 'First plan saved!',
      body: 'You\'re all set. Come back each day to track your meals.',
    })
  }

  const allNudges = nudges.slice(0, 4)
  const unreadNudges = allNudges.filter(n => !dismissedIds.includes(n.id))
  const unreadCount = unreadNudges.length

  const markAsRead = async (id: string) => {
    if (dismissedIds.includes(id)) return
    const updated = [...dismissedIds, id]
    setDismissedIds(updated)
    try { await setDismissedNotifications(updated) } catch {}
  }

  const markAllAsRead = async () => {
    const updated = Array.from(new Set([...dismissedIds, ...allNudges.map(n => n.id)]))
    setDismissedIds(updated)
    try { await setDismissedNotifications(updated) } catch {}
  }

  return (
    <div ref={bellRef} style={{ position: 'relative' }}>
      <button
        onClick={() => setOpen(o => !o)}
        style={{
          width: 34, height: 34, borderRadius: 10, background: open ? C.accent : C.white,
          border: `1px solid ${open ? C.accent : C.cardBdr}`,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          cursor: 'pointer', position: 'relative', transition: 'all .15s',
          flexShrink: 0,
        }}
      >
        <Bell size={14} style={{ color: open ? 'white' : C.muted }} />
        {unreadCount > 0 && !open && (
          <span style={{
            position: 'absolute', top: -4, right: -4, minWidth: 16, height: 16, padding: '0 3px',
            borderRadius: 999, background: '#ef4444', border: '1.5px solid white',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 9.5, fontWeight: 800, color: 'white', lineHeight: 1,
          }}>{unreadCount > 9 ? '9+' : unreadCount}</span>
        )}
      </button>

      {open && (
          <div style={{
            position: 'absolute', top: 'calc(100% + 8px)', right: 0,
            width: 320, background: C.white, borderRadius: 18,
            border: `1px solid ${C.cardBdr}`, boxShadow: '0 16px 48px rgba(0,0,0,0.12)',
            zIndex: 50, overflow: 'hidden',
          }}>
            {/* Header */}
            <div style={{ padding: '14px 16px 10px', borderBottom: `1px solid ${C.cardBdr}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <p style={{ fontSize: 13, fontWeight: 800, color: C.txt }}>Notifications</p>
              {unreadCount > 0 ? (
                <button onClick={markAllAsRead}
                  style={{ fontSize: 11, color: C.accentDark, background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700, fontFamily: "'Plus Jakarta Sans',sans-serif" }}>
                  Mark all as read
                </button>
              ) : (
                <span style={{ fontSize: 11, color: C.faint, fontWeight: 600 }}>All read</span>
              )}
            </div>

            {/* Nudges */}
            <div style={{ maxHeight: 380, overflowY: 'auto' }}>
              {allNudges.length === 0 ? (
                <div style={{ padding: '32px 16px', textAlign: 'center' }}>
                  <p style={{ fontSize: 24, marginBottom: 8 }}>✅</p>
                  <p style={{ fontSize: 13, fontWeight: 700, color: C.txt, marginBottom: 4 }}>All caught up!</p>
                  <p style={{ fontSize: 12, color: C.faint }}>No updates right now.</p>
                </div>
              ) : allNudges.map((n, i) => {
                const isRead = dismissedIds.includes(n.id)
                return (
                <div key={n.id} onClick={() => markAsRead(n.id)} style={{
                  padding: '12px 16px',
                  borderBottom: i < allNudges.length - 1 ? `1px solid ${C.cardBdr}` : 'none',
                  background: isRead ? 'transparent' : (n.urgent ? 'rgba(239,68,68,0.03)' : 'rgba(198,160,246,0.04)'),
                  cursor: 'pointer',
                  opacity: isRead ? 0.55 : 1,
                  transition: 'opacity .15s, background .15s',
                }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                    <span style={{
                      width: 34, height: 34, borderRadius: 10, flexShrink: 0,
                      background: n.urgent ? '#FEF2F2' : '#F9F8F6',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16,
                    }}>{n.icon}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {!isRead && <span style={{ width: 6, height: 6, borderRadius: '50%', background: C.accent, flexShrink: 0 }} />}
                        <p style={{ fontSize: 12.5, fontWeight: 700, color: n.urgent && !isRead ? '#b91c1c' : C.txt, marginBottom: 2 }}>{n.title}</p>
                      </div>
                      <p style={{ fontSize: 11.5, color: C.muted, lineHeight: 1.4 }}>{n.body}</p>
                      {n.action && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation()
                            setOpen(false)
                            if (n.id === 'gen_limit' || n.id === 'gen_limit_full') {
                              onUpgrade('generation_limit')
                            } else if (n.id === 'plans_limit') {
                              onUpgrade('save_plan')
                            } else {
                              onNav(n.action!.nav)
                            }
                          }}
                          style={{
                            marginTop: 8, fontSize: 11, fontWeight: 700, color: 'white',
                            background: n.urgent ? '#ef4444' : C.accentDark,
                            border: 'none', borderRadius: 6, padding: '4px 10px',
                            cursor: 'pointer', fontFamily: "'Plus Jakarta Sans',sans-serif",
                          }}
                        >{n.action.label}</button>
                      )}
                    </div>
                  </div>
                </div>
              )})}
            </div>
          </div>
      )}
    </div>
  )
}

// ─── Sidebar ──────────────────────────────────────────────────────────────────
type NavId = "overview" | "planner" | "plans" | "recipes" | "generate" | "profile" | "logout"
interface SidebarProps { active: string; onNav: (id: NavId) => void; userData: UserData; hasDraft: boolean }

function Sidebar({ active, onNav, userData, hasDraft }: SidebarProps) {
  const main = [
    { id: "overview" as NavId, icon: LayoutDashboard, label: "Overview" },
    { id: "planner" as NavId, icon: Calendar, label: "Meal Planner" },
    { id: "plans" as NavId, icon: BookmarkCheck, label: "Saved Plans" },
    { id: "recipes" as NavId, icon: Heart, label: "Saved Recipes" },
    { id: "generate" as NavId, icon: Sparkles, label: "Generate Plan" },
  ]
  const settings = [
    { id: "profile" as NavId, icon: User, label: "Profile", danger: false },
    { id: "logout" as NavId, icon: LogOut, label: "Log Out", danger: true },
  ]

  function Item({ item }: { item: { id: NavId; icon: React.ElementType; label: string; danger?: boolean } }) {
    const on = active === item.id
    return (
      <button onClick={() => onNav(item.id)} style={{
        width: "100%", display: "flex", alignItems: "center", gap: 9, padding: "7px 10px",
        borderRadius: 10, border: "none", cursor: "pointer", marginBottom: 1,
        background: on ? "rgba(198,160,246,0.10)" : "transparent",
        color: on ? C.txt : item.danger ? C.red : C.muted,
        fontFamily: "'Plus Jakarta Sans',sans-serif", fontWeight: on ? 700 : 500, fontSize: 13,
        textAlign: "left", transition: "all .12s",
        borderLeft: on ? `3px solid ${C.accentDark}` : "3px solid transparent",
      }}
        onMouseEnter={e => { if (!on) (e.currentTarget as HTMLElement).style.background = "#F9F8F6" }}
        onMouseLeave={e => { if (!on) (e.currentTarget as HTMLElement).style.background = "transparent" }}
      >
        <span style={{
          width: 28, height: 28, borderRadius: 8, display: "flex", alignItems: "center",
          justifyContent: "center", flexShrink: 0,
          background: on ? "rgba(181,141,245,0.22)" : "rgba(0,0,0,0.04)"
        }}>
          <item.icon size={13} />
        </span>
        {item.label}
        {item.id === "overview" && hasDraft && (
          <span aria-label="Unsaved plan draft" title="Unsaved plan draft" style={{
            width: 6, height: 6, borderRadius: "50%", background: C.accentDark, flexShrink: 0
          }} />
        )}
        {on && <div style={{ marginLeft: "auto", width: 5, height: 5, borderRadius: "50%", background: C.accentDark }} />}
      </button>
    )
  }

  return (
    <aside className="desktop-sidebar" style={{width:220,background:C.white,flexDirection:"column",
      height:"100%",borderRight:`1px solid ${C.sideBdr}`,flexShrink:0}}>
        <div style={{ padding: "18px 16px 14px", borderBottom: `1px solid ${C.sideBdr}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
            <img
              src={logo}
              alt="Edible"
              style={{ width: 32, height: 32, objectFit: "contain" }}
            />
            <span style={{ fontFamily: "'Plus Jakarta Sans',sans-serif", fontSize: 16, fontWeight: 800, color: C.txt }}>
              Edible
            </span>
          </div>
        </div>
        <div style={{ padding: "12px 12px 6px" }}>
          <button onClick={() => onNav("generate")} style={{
            width: "100%", background: C.accent, color: "white", padding: "9px 12px",
            borderRadius: 10, fontWeight: 700, fontSize: 12.5, border: "none", cursor: "pointer",
            display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
            fontFamily: "'Plus Jakarta Sans',sans-serif", boxShadow: "0 4px 14px rgba(198,160,246,0.4)"
          }}>
            <Plus size={14} /> Generate Plan
          </button>
        </div>
        <nav style={{ padding: "6px 10px" }}>
          <p style={{
            fontSize: 9.5, fontWeight: 700, color: C.faint, letterSpacing: ".12em",
            textTransform: "uppercase", padding: "8px 10px 5px"
          }}>Main Menu</p>
          {main.map(i => <Item key={i.id} item={i} />)}
        </nav>
        <div style={{ flex: 1 }} />
        <nav style={{ padding: "0 10px 6px", borderTop: `1px solid ${C.sideBdr}`, marginTop: 12 }}>
          <p style={{
            fontSize: 9.5, fontWeight: 700, color: C.faint, letterSpacing: ".12em",
            textTransform: "uppercase", padding: "10px 10px 5px"
          }}>Settings</p>
          {settings.map(i => <Item key={i.id} item={i} />)}
        </nav>
        <div style={{ padding: "12px 12px 20px", borderTop: `1px solid ${C.sideBdr}`, marginTop: 8 }}>
          <div style={{
            display: "flex", alignItems: "center", gap: 9, padding: "6px 8px",
            borderRadius: 10, background: "#F9F8F6"
          }}>
            <UserAvatar userData={userData} size={30} fontSize={12} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <p style={{ color: C.txt, fontSize: 11.5, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{userData.name}</p>
                <PlanBadge size="sm" showIcon={false} />
              </div>
              <p style={{ color: C.faint, fontSize: 10, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{userData.email}</p>
            </div>
          </div>
        </div>
    </aside>
  )
}

// ─── Overview ─────────────────────────────────────────────────────────────────
interface OverviewProps {
  plans: Plan[]
  savedPlans: Plan[]
  savedRecipesCount: number
  isLoadingPlans: boolean
  onNav: (id: NavId) => void
  onOpenPlan: (id: string) => void
  userData: UserData
  draft: PlanDraft | null
  isSavingDraft: boolean
  onUseDraft: () => void
  onDismissDraft: () => void
}

function Overview({ plans, savedPlans, savedRecipesCount, isLoadingPlans, onNav, onOpenPlan, userData, draft, isSavingDraft, onUseDraft, onDismissDraft, selectedPlanId }: OverviewProps & { selectedPlanId: string | null }) {
  const activeDaysLeft = savedPlans.reduce((total, plan) => total + getPlanDaysRemaining(plan), 0)
  const selectedPlan = plans.find(p => p.id === selectedPlanId) || plans[0] || null
  const planStartDate = selectedPlan?.activatedAt ? new Date(selectedPlan.activatedAt) : new Date()
  const todayIdx = getToday(planStartDate)
  const planner = buildPlannerFromPlans(plans, selectedPlanId)
  const todayMeals = selectedPlan && isPlanActive(selectedPlan) ? planner[todayIdx] || [] : []
  const consumed = todayMeals.reduce((a, m) => a + m.cal, 0)
  const target = 1800
  const macros = calcMacros(todayMeals)
  const r = 44, cx = 60, cy = 60, circ = 2 * Math.PI * r
  const dash = circ
  const now = new Date()
  const weekday = now.toLocaleDateString("en-US", { weekday: "long" })
  const monthDay = now.toLocaleDateString("en-US", { month: "long", day: "numeric" })
  const activePlan = plans.find(p => p.id === selectedPlanId)
  const recentSavedPlans = [...savedPlans].sort((a, b) => {
    const aCreatedAt = a.createdAt ? Date.parse(a.createdAt) : Number.NaN
    const bCreatedAt = b.createdAt ? Date.parse(b.createdAt) : Number.NaN
    const aMissingDate = !Number.isFinite(aCreatedAt)
    const bMissingDate = !Number.isFinite(bCreatedAt)
    if (aMissingDate || bMissingDate) {
      return aMissingDate === bMissingDate ? 0 : aMissingDate ? 1 : -1
    }
    return bCreatedAt - aCreatedAt
  }).slice(0, 2)
  return (
    <div>
      <div className="dash-overview-card" style={{
        background: C.white,
        borderRadius: 24, padding: "26px 26px 34px", marginBottom: 0, position: "relative", overflow: "hidden",
        boxShadow: "0 8px 32px rgba(198,160,246,0.08)",
        border: "1px solid rgba(198,160,246,0.1)"
      }}>
        <div style={{
          position: "absolute", top: -40, right: -40, width: 180, height: 180,
          borderRadius: "50%", background: "rgba(255,255,255,0.08)"
        }} />
        <div style={{
          position: "absolute", bottom: -20, left: 60, width: 100, height: 100,
          borderRadius: "50%", background: "rgba(255,255,255,0.05)"
        }} />
        <div style={{ position: "relative", zIndex: 1 }}>
          <div style={{
            display: "flex", alignItems: "center", gap: 10,
            background: "#F9F8F6",
            borderRadius: 999, padding: "8px 16px", width: "fit-content",
            marginBottom: 14, boxShadow: "0 2px 8px rgba(0,0,0,0.02)"
          }}>
            <CalendarDays size={16} style={{ color: C.txt }} />
            <div style={{ lineHeight: 1.1 }}>
              <p style={{ color: C.txt, fontSize: 12.5, fontWeight: 700 }}>{weekday}</p>
              <p style={{ color: C.faint, fontSize: 12.5, fontWeight: 500 }}>{monthDay}</p>
            </div>
          </div>
          <h1 className="dash-overview-title" style={{ fontSize: 28, fontWeight: 700, color: C.txt, marginBottom: 20, letterSpacing: "-0.02em" }}>
            Hello, {userData.name}{" "}
            <span style={{ fontSize: 18, display: "inline-block", verticalAlign: "middle", transform: "translateY(-1px)" }}>👋</span>
          </h1>
          <div className="dash-stats-grid">
            {[
              { label: "Saved Plans", value: savedPlans.length, Icon: ClipboardList },
              { label: "Active days left", value: activeDaysLeft, Icon: CalendarDays },
              { label: "Saved Recipes", value: savedRecipesCount, Icon: UtensilsCrossed },
            ].map((s, i) => (
              <div key={i} className="dash-stat-card" style={{
                background: "#F9F8F6",
                borderRadius: 18,
                padding: "16px 20px",
                boxShadow: "0 4px 12px rgba(0,0,0,0.02)",
                backdropFilter: "none"
              }}>
                <div style={{ marginBottom: 6 }}>
                  <s.Icon size={20} style={{ color: C.txt }} />
                </div>
                <p className="dash-stat-value" style={{ fontWeight: 700, fontSize: 28, color: C.txt, lineHeight: 1, marginBottom: 3, letterSpacing: "-1px" }}>{s.value}</p>
                <p className="dash-stat-label" style={{ color: C.faint, fontSize: 11, fontWeight: 500 }}>{s.label}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
      {draft && (
        <div className="dash-draft-card" style={{
          display: "flex", alignItems: "center", gap: 12, flexWrap: "nowrap",
          background: C.white, border: `1px dashed ${C.accent}`, borderRadius: 18,
          padding: 14, marginTop: 16, boxShadow: "0 4px 20px rgba(0,0,0,0.03)"
        }}>
          <div className="dash-draft-photo" style={{ width: 96, height: 96, flexShrink: 0, borderRadius: 14, overflow: "hidden", background: "linear-gradient(135deg, #F5EDFF, #FDF7F0)" }}>
            <PlanPhotoMosaic planData={draft.result} fallbackPhotos={DRAFT_PHOTO_FALLBACKS} />
          </div>
          <div className="dash-draft-content" style={{ display: "flex", flex: "1 1 0%", minWidth: 0, flexDirection: "column", justifyContent: "center", gap: 6 }}>
            <p style={{ margin: 0, fontSize: 15, fontWeight: 800, color: C.txt, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{draft.title}</p>
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.35 }}>
              <span style={{ color: C.purple, fontWeight: 700 }}>New, not saved yet</span>
              <span style={{ color: C.muted }}> · {draft.result.days.length} days, {countMeals(draft.result)} meals</span>
            </p>
            <div className="dash-draft-actions" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "nowrap" }}>
              <button onClick={onUseDraft} disabled={isSavingDraft} style={{
                flex: "0 0 auto", minHeight: 36, border: 0, borderRadius: 10, padding: "8px 12px",
                background: C.accent, color: C.txt, fontSize: 12, fontWeight: 800,
                whiteSpace: "nowrap",
                cursor: isSavingDraft ? "wait" : "pointer", opacity: isSavingDraft ? 0.65 : 1
              }}>{isSavingDraft ? "Saving..." : "Use this plan"}</button>
              <button onClick={onDismissDraft} disabled={isSavingDraft} style={{
                flex: "0 0 auto", minHeight: 36, border: `1px solid ${C.cardBdr}`, borderRadius: 10,
                padding: "8px 12px", background: C.white, color: C.muted,
                fontSize: 12, fontWeight: 700, whiteSpace: "nowrap", cursor: isSavingDraft ? "wait" : "pointer"
              }}>Dismiss</button>
            </div>
          </div>
        </div>
      )}
      <div className="dash-two-col" style={{ marginTop: 24 }}>
        <div style={{ background: C.white, borderRadius: 20, padding: "20px", boxShadow: "0 4px 20px rgba(0,0,0,0.03)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 8 }}>
              <p className="dash-section-title" style={{ fontWeight: 700, fontSize: 14, color: C.txt }}>Today's Meals</p>
              {activePlan && (
                <span style={{ fontSize: 10, fontWeight: 700, color: "white", background: C.accent, padding: "1px 8px", borderRadius: 4, textTransform: "uppercase" }}>
                  Plan: {activePlan.title}
                </span>
              )}
            </div>
            <button onClick={() => onNav("planner")}
              style={{ fontSize: 11, color: C.purple, background: "none", border: "none", cursor: "pointer", fontWeight: 600 }}>
              Open Planner →
            </button>
          </div>
          {todayMeals.length > 0 ? todayMeals.map((m, i) => {
            const MealIcon = MICON[m.type] || Sunrise
            return (
              <div key={i} className="dash-meal-item" style={{
                display: "flex", gap: 10, alignItems: "center", padding: "10px 0",
                borderBottom: i < todayMeals.length - 1 ? `1px solid rgba(0,0,0,0.03)` : "none"
              }}>
                <MealImage name={m.name} type={m.type} size={34} imageUrl={(m as any).imageUrl} />
                <div style={{ flex: 1 }}>
                  <p style={{ fontSize: 12.5, fontWeight: 600, color: C.txt }}>{cleanMealTitle(m.name)}</p>
                  <p style={{ fontSize: 11, color: C.faint }}>{m.type} · {m.cal} kcal · {m.time} min</p>
                </div>
              </div>
            )
          }) : <p style={{ fontSize: 13, color: C.faint, padding: "12px 0", textAlign: "center" }}>No meals planned today</p>}
        </div>
        <div className="dash-calories-card" style={{ background: C.white, borderRadius: 20, padding: "20px", boxShadow: "0 4px 20px rgba(0,0,0,0.03)" }}>
          <p style={{ fontWeight: 700, fontSize: 14, color: C.txt, marginBottom: 14 }}>Today's Calories</p>
          <div className="dash-overview-calories-row">
            <div className="dash-overview-ring-wrapper" style={{ width: 120, height: 120, flexShrink: 0 }}>
              <svg viewBox="0 0 120 120" style={{ width: "100%", height: "100%", display: "block" }}>
                <circle cx={cx} cy={cy} r={r} fill="none" stroke="#F3F4F6" strokeWidth={10} />
                <circle cx={cx} cy={cy} r={r} fill="none" stroke={C.accent} strokeWidth={10}
                  strokeDasharray={`${dash} ${circ}`} strokeDashoffset={0} strokeLinecap="round"
                  transform="rotate(-90 60 60)" />
                <text x={cx} y={cy - 7} textAnchor="middle" dominantBaseline="middle"
                  style={{ fontSize: 20, fontWeight: 800, fill: C.txt, fontFamily: "'Plus Jakarta Sans',sans-serif" }}>{consumed}</text>
                <text x={cx} y={cy + 13} textAnchor="middle" dominantBaseline="middle"
                  style={{ fontSize: 9.5, fontWeight: 600, fill: C.faint, fontFamily: "'Plus Jakarta Sans',sans-serif" }}>kcal</text>
              </svg>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                <p style={{ margin: 0, padding: 0, fontSize: 22, fontWeight: 800, color: C.txt, lineHeight: 1.1 }}>{consumed}</p>
                <p style={{ margin: 0, padding: 0, fontSize: 11, color: C.faint, fontWeight: 500, lineHeight: 1 }}>kcal total</p>
              </div>
              <p style={{ margin: 0, padding: 0, fontSize: 12, color: C.muted, fontWeight: 700, lineHeight: 1.2 }}>across {todayMeals.length} meal{todayMeals.length !== 1 ? 's' : ''}</p>
              <div className="macro-badges-container" style={{ display: "flex", gap: 6, marginTop: 4, flexWrap: "wrap" }}>
                {[{ l: "Protein", v: macros.p, c: "#ef4444" }, { l: "Carbs", v: macros.c, c: "#f59e0b" }, { l: "Fat", v: macros.f, c: C.purple }].map((m, i) => (
                  <span key={i} style={{
                    display: "inline-flex", alignItems: "center", gap: 5,
                    fontSize: 11, fontWeight: 700, color: C.txt, background: "#F3F4F6",
                    padding: "4px 10px", borderRadius: 999
                  }}>
                    <span style={{ width: 6, height: 6, borderRadius: "50%", background: m.c }} />
                    {m.v}g {m.l}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
      <div style={{ marginTop: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <p style={{ fontWeight: 700, fontSize: 14, color: C.txt }}>Recently Saved Plans</p>
          <button onClick={() => onNav("plans")}
            style={{ fontSize: 11, color: C.purple, background: "none", border: "none", cursor: "pointer", fontWeight: 600 }}>
            View all →
          </button>
        </div>
        {recentSavedPlans.length > 0 && (
          <div className="dash-two-col">
            {recentSavedPlans.map(plan => {
              const dm = DIET[plan.diet] || DIET.Balanced
              const isActive = plan.id === selectedPlanId && isPlanActive(plan)
              const savedDate = new Date(plan.createdAt || plan.date).toLocaleDateString("en-US", { month: "short", day: "numeric" })
              return (
                <div key={plan.id} role="link" aria-label={`Open plan: ${plan.title}`} tabIndex={0}
                  onClick={() => onOpenPlan(plan.id)}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      onOpenPlan(plan.id)
                    }
                  }}
                  style={{
                    background: C.white, borderRadius: 18, padding: 10, border: `1px solid ${C.cardBdr}`,
                    boxShadow: isActive ? `0 0 0 2px ${C.accent}` : undefined,
                    display: "flex", alignItems: "center", gap: 12, cursor: "pointer", transition: "all .18s",
                    position: "relative", minWidth: 0
                  }}
                  onMouseEnter={e => {
                    const card = e.currentTarget as HTMLElement
                    card.style.transform = "translateY(-2px)"
                    card.style.boxShadow = `${isActive ? `0 0 0 2px ${C.accent}, ` : ""}0 8px 24px rgba(0,0,0,0.07)`
                  }}
                  onMouseLeave={e => {
                    const card = e.currentTarget as HTMLElement
                    card.style.transform = ""
                    card.style.boxShadow = isActive ? `0 0 0 2px ${C.accent}` : ""
                  }}>
                  <div style={{ width: 104, height: 104, borderRadius: 16, overflow: "hidden", flexShrink: 0, background: "linear-gradient(135deg, #F5EDFF, #FDF7F0)" }}>
                    <PlanPhotoMosaic planData={plan.planData} />
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, marginBottom: 7 }}>
                      <p style={{ minWidth: 0, margin: 0, fontSize: 13, fontWeight: 700, color: C.txt, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{plan.title}</p>
                      {isActive && (
                        <span style={{ flexShrink: 0, background: C.accent, color: "white", fontSize: 10, fontWeight: 700, padding: "3px 7px", borderRadius: 999 }}>ACTIVE</span>
                      )}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, marginBottom: 5 }}>
                      <span style={{ flexShrink: 0, fontSize: 10, fontWeight: 600, color: dm.col, background: dm.bg, padding: "3px 8px", borderRadius: 999 }}>{plan.diet}</span>
                      <p style={{ minWidth: 0, margin: 0, fontSize: 11, color: C.muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {plan.days.length} days · {countMeals(plan.planData)} meals
                      </p>
                    </div>
                    <p style={{ margin: 0, fontSize: 11, color: C.faint }}>Saved {savedDate}</p>
                  </div>
                  <ChevronRight size={16} aria-hidden="true" style={{ color: C.faint, flexShrink: 0 }} />
                </div>
              )
            })}
          </div>
        )}
        {!isLoadingPlans && savedPlans.length === 0 && (
          <div onClick={() => onNav("generate")} style={{
            background: "linear-gradient(135deg,#1a0533,#2d0a5e)", borderRadius: 16,
            padding: "18px 22px", display: "flex", alignItems: "center", gap: 16, cursor: "pointer", marginTop: 8
          }}>
            <div style={{
              width: 42, height: 42, borderRadius: 12, background: "rgba(198,160,246,0.2)",
              display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0
            }}>
              <Sparkles size={20} style={{ color: C.accent }} />
            </div>
            <div style={{ flex: 1 }}>
              <p style={{ color: "white", fontSize: 14, fontWeight: 700, marginBottom: 2 }}>Plan your first week</p>
              <p style={{ color: "rgba(198,160,246,0.6)", fontSize: 12 }}>Upload a receipt, get a full meal plan in seconds</p>
            </div>
            <ArrowUpRight size={16} style={{ color: C.accent, flexShrink: 0 }} />
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Meal Planner ─────────────────────────────────────────────────────────────
interface MealPlannerProps { plans: Plan[] }

function MealPlanner({ plans, selectedPlanId }: MealPlannerProps & { selectedPlanId: string | null }) {
  const navigate = useNavigate()
  const location = useLocation()
  const selectedPlan = plans.find(p => p.id === selectedPlanId) || plans[0] || null
  const startDate = selectedPlan?.activatedAt ? new Date(selectedPlan.activatedAt) : new Date()
  const todayIdx = getToday(startDate)
  const endDate = new Date(startDate)
  endDate.setDate(startDate.getDate() + 6)
  const weekLabel = startDate.getMonth() === endDate.getMonth()
    ? `${startDate.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}–${endDate.toLocaleDateString('en-US', { day: 'numeric' })}, ${endDate.getFullYear()}`
    : `${startDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${endDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${endDate.getFullYear()}`
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const startDow = startDate.getDay()
  const WEEK = Array.from({ length: 7 }, (_, i) => DAY_NAMES[(startDow + i) % 7])
  const currentDates = getDates(startDate)
  const [day, setDay] = useState(todayIdx)
  const [extraMeals, setExtraMeals] = useState<CustomMeal[]>([])
  const planner = buildPlannerFromPlans(plans, selectedPlanId)
  const planMeals = planner[day] || []

  // Load custom meals from localStorage whenever day or plan changes
  useEffect(() => {
    const planId = selectedPlan?.id || 'none'
    setExtraMeals(loadCustomMeals(planId, day))
  }, [day, selectedPlan?.id])

  const allMeals = [
    ...planMeals,
    ...extraMeals.map(m => ({ type: m.type, name: m.name, cal: m.cal, time: m.time, rawMeal: m.rawMeal }))
  ]
  const consumed = allMeals.reduce((a, m) => a + m.cal, 0)
  const target = 1800
  const macros = calcMacros(allMeals)
  const r = 52, cx = 70, cy = 70, circ = 2 * Math.PI * r
  const dash = circ


  return (
    <div>
      <div style={{ marginBottom: 22 }}>
        <h1 style={{ fontSize: 24, fontWeight: 800, color: C.txt }}>Meal Planner</h1>
        <p style={{ color: C.muted, fontSize: 13, marginTop: 3 }}>Week of {weekLabel}</p>
      </div>
      <div className="dash-day-strip">
        {WEEK.map((d, i) => {
          const sel = i === day, isToday = i === todayIdx
          const hasPlan = (planner[i] || []).length > 0
          const hasCustom = loadCustomMeals(selectedPlan?.id || 'none', i).length > 0
          const has = hasPlan || hasCustom
          return (
            <button key={d} onClick={() => setDay(i)} 
              className="dash-day-btn"
              style={{
                border: sel ? "none" : `1px solid ${C.cardBdr}`,
                background: sel ? `linear-gradient(135deg,${C.accentDark},${C.accent})` : "rgba(198,160,246,0.06)",
                boxShadow: sel ? `0 10px 28px rgba(198,160,246,0.28)` : "none"
              }}>
              <span style={{ fontSize: 10, fontWeight: 500, marginBottom: 4, color: sel ? "rgba(255,255,255,0.78)" : C.faint }}>{d}</span>
              <span style={{ fontWeight: 700, fontSize: 15, color: sel ? "white" : isToday ? C.accent : C.txt }}>{currentDates[i]}</span>
              <div style={{ width: 18, height: 6, borderRadius: 999, marginTop: 6, background: has ? (sel ? "rgba(255,255,255,0.65)" : "rgba(198,160,246,0.55)") : "transparent", border: has && !sel ? "1px solid rgba(198,160,246,0.30)" : "none" }} />
            </button>
          )
        })}
      </div>
      <div className="dash-planner-grid">
        <div>
          <div style={{ marginBottom: 12 }}>
            <p className="dash-planner-date-header" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {WEEK[day]}, {new Date().toLocaleDateString('en-US', { month: 'short' })} {currentDates[day]}{day === todayIdx ? " · Today" : ""}
            </p>
          </div>
          {allMeals.length > 0 ? allMeals.map((m, i) => {
            const isExtra = i >= planMeals.length
            return (
              <div key={i}
                style={{
                  background: C.white, borderRadius: 16, padding: "14px 18px",
                  boxShadow: "0 2px 12px rgba(0,0,0,0.02)", display: "flex", gap: 12, alignItems: "center", marginBottom: 10, transition: "all .2s ease",
                  position: "relative"
                }}>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', flex: 1, cursor: m.rawMeal ? 'pointer' : 'default', minWidth: 0 }}
                  onClick={() => { if (m.rawMeal) navigate(`/recipe/${day}/${m.type}`, { state: { meal: m.rawMeal, fromDashboard: true, from: location.pathname } }) }}
                  onMouseEnter={e => { if (m.rawMeal) (e.currentTarget as HTMLElement).style.opacity = '0.85' }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.opacity = '1' }}>
                  <MealImage name={m.name} type={m.type} imageUrl={(m as any).imageUrl} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ fontSize: 11.5, fontWeight: 700, color: MCOL[m.type] || C.purple, marginBottom: 2 }}>{m.type}</p>
                    <p style={{ fontSize: 14, fontWeight: 700, color: C.txt, marginBottom: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{cleanMealTitle(m.name)}</p>
                    <p style={{ fontSize: 11, color: C.faint, fontWeight: 500 }}>{m.cal > 0 ? `${m.cal} kcal` : '-- kcal'} · {m.time > 0 ? `${m.time} min` : '--'}</p>
                  </div>
                  {m.rawMeal && !isExtra && <ChevronRight size={16} style={{ color: C.faint, flexShrink: 0 }} />}
                </div>
                {isExtra && (
                  <button
                    onClick={() => {
                      const planId = selectedPlan?.id || 'none'
                      const extraIdx = i - planMeals.length
                      const updated = extraMeals.filter((_, ei) => ei !== extraIdx)
                      persistCustomMeals(planId, day, updated)
                      setExtraMeals(updated)
                    }}
                    title="Remove meal"
                    style={{ width: 26, height: 26, borderRadius: 999, background: '#FEF2F2', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, transition: 'background .15s' }}
                    onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#FECACA'}
                    onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = '#FEF2F2'}>
                    <X size={12} style={{ color: C.red }} />
                  </button>
                )}
              </div>
            )
          }) : (
            <div style={{ background: C.white, borderRadius: 18, padding: 40, border: `2px dashed rgba(0,0,0,0.05)`, textAlign: "center" }}>
              <Utensils size={34} style={{ color: C.purple, marginBottom: 10 }} />
              <p style={{ fontWeight: 700, color: C.txt, marginBottom: 6 }}>No meals planned</p>
              <p style={{ fontSize: 13, color: C.muted }}>Add from your saved recipes, or generate a new plan</p>
            </div>
          )}
        </div>
        <div>
          <div className="dash-planner-calories-card">
            <p style={{ fontWeight: 700, fontSize: 13, color: C.txt, marginBottom: 12 }}>Calories</p>
            <div className="dash-planner-ring-wrapper" style={{ maxWidth: 140, margin: "0 auto", width: "100%", height: "auto" }}>
              <svg viewBox="0 0 140 140" style={{ width: "100%", height: "100%", display: "block" }}>
                <circle cx={cx} cy={cy} r={r} fill="none" stroke="#F3F4F6" strokeWidth={12} />
                <circle cx={cx} cy={cy} r={r} fill="none" stroke={C.accent} strokeWidth={12}
                  strokeDasharray={`${dash} ${circ}`} strokeDashoffset={0} strokeLinecap="round"
                  transform="rotate(-90 70 70)" />
                <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle"
                  style={{ fontSize: 26, fontWeight: 800, fill: C.txt, fontFamily: "'Plus Jakarta Sans',sans-serif" }}>{consumed}</text>
              </svg>
            </div>
            <p style={{ fontSize: 12, color: C.muted, fontWeight: 600, marginTop: 6 }}>
              across {allMeals.length} meal{allMeals.length !== 1 ? 's' : ''}
            </p>
          </div>
          <div style={{ background: C.white, borderRadius: 20, padding: "16px 20px", boxShadow: "0 4px 20px rgba(0,0,0,0.03)" }}>
            <p style={{ fontWeight: 700, fontSize: 13, color: C.txt, marginBottom: 12 }}>Macros</p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              {[{ l: "Protein", v: macros.p, c: "#ef4444" }, { l: "Carbs", v: macros.c, c: "#f59e0b" }, { l: "Fat", v: macros.f, c: C.purple }].map((m, i) => (
                <span key={i} style={{
                  display: "inline-flex", alignItems: "center", gap: 6,
                  fontSize: 11.5, fontWeight: 700, color: C.txt, background: "#F3F4F6",
                  padding: "5px 12px", borderRadius: 999
                }}>
                  <span style={{ width: 6, height: 6, borderRadius: "50%", background: m.c }} />
                  {m.v}g {m.l}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>


    </div>
  )
}


// ─── Saved Plans ──────────────────────────────────────────────────────────────
interface SavedPlansProps { 
  plans: Plan[]; 
  activePlanId: string | null; 
  onActivatePlan: (id: string) => Promise<void>;
  onDeletePlan: (id: string) => void;
  onNav: (id: NavId) => void;
  onOpenPlan: (id: string) => void;
}

function SavedPlans({ plans, activePlanId, onActivatePlan, onDeletePlan, onNav, onOpenPlan }: SavedPlansProps) {
  const [filter, setFilter] = useState<DietKey>("All")
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [activatingId, setActivatingId] = useState<string | null>(null)
  const [sharingId, setSharingId] = useState<string | null>(null)
  const [activatingLoading, setActivatingLoading] = useState(false)
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!openMenuId) return

    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setOpenMenuId(null)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenuId(null)
    }

    document.addEventListener("pointerdown", handlePointerDown)
    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown)
      document.removeEventListener("keydown", handleKeyDown)
    }
  }, [openMenuId])

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
  }, [])

  const showShareToast = () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToastMessage("Link copied")
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null)
      toastTimerRef.current = null
    }, 2500)
  }

  const diets = ["All" as DietKey, ...Array.from(new Set(plans.map(p => p.diet)))]
  const visible = plans.filter(p => filter === "All" || p.diet === filter)
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18 }}>
        <h1 style={{ fontSize: 24, fontWeight: 700, color: C.txt, letterSpacing: "-0.01em" }}>Saved Plans</h1>
        <span style={{
          fontSize: 12, color: C.muted, background: C.white, fontWeight: 600,
          boxShadow: "0 2px 8px rgba(0,0,0,0.02)", padding: "5px 14px", borderRadius: 999
        }}>{visible.length} saved</span>
      </div>
      <div style={{ display: "flex", gap: 7, marginBottom: 22, flexWrap: "wrap" }}>
        {diets.map(d => {
          const dm = DIET[d] || DIET.Balanced, on = filter === d
          return (
            <button key={d} onClick={() => setFilter(d)} style={{
              display: "flex", alignItems: "center", gap: 5, padding: "6px 14px", borderRadius: 999,
              fontSize: 12.5, fontWeight: on ? 700 : 500,
              border: on ? "none" : `1px solid rgba(0,0,0,0.04)`,
              boxShadow: on ? `0 4px 12px ${dm.col}40` : "none",
              background: on ? dm.col : C.white, color: on ? "white" : dm.col,
              cursor: "pointer", transition: "all .15s", fontFamily: "'Plus Jakarta Sans',sans-serif"
            }}>
              <dm.icon size={16} style={{ color: on ? "white" : dm.col }} />{d}
            </button>
          )
        })}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(270px,1fr))", gap: 14, alignItems: "stretch" }}>
        {visible.map(plan => {
          const dm = DIET[plan.diet] || DIET.Balanced
          const isActive = plan.id === activePlanId && isPlanActive(plan)
          return (
            <div key={plan.id} role="link" aria-label={`Open plan: ${plan.title}`} tabIndex={0}
              onClick={e => {
                if ((e.target as HTMLElement).closest("button")) return
                onOpenPlan(plan.id)
              }}
              onKeyDown={e => {
                if (e.target !== e.currentTarget) return
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault()
                  onOpenPlan(plan.id)
                }
              }}
              style={{
                background: C.white, borderRadius: 16, overflow: "hidden",
                border: `1px solid ${C.cardBdr}`,
                boxShadow: isActive ? `0 0 0 2px ${C.accent}` : undefined,
                cursor: "pointer", transition: "all .18s",
                position: "relative", display: "flex", flexDirection: "column", minWidth: 0
              }}
              onMouseEnter={e => {
                (e.currentTarget as HTMLElement).style.transform = "translateY(-2px)";
                (e.currentTarget as HTMLElement).style.boxShadow = `${isActive ? `0 0 0 2px ${C.accent}, ` : ""}0 8px 24px rgba(0,0,0,0.07)`
              }}
              onMouseLeave={e => {
                (e.currentTarget as HTMLElement).style.transform = "";
                (e.currentTarget as HTMLElement).style.boxShadow = isActive ? `0 0 0 2px ${C.accent}` : ""
              }}>
              <div style={{ aspectRatio: "16 / 10", position: "relative", overflow: "hidden", background: "linear-gradient(135deg, #F5EDFF, #FDF7F0)", flexShrink: 0 }}>
                <PlanPhotoMosaic planData={plan.planData} />
                <div aria-hidden="true" style={{ position: "absolute", inset: 0, height: 94, pointerEvents: "none", background: "linear-gradient(180deg, rgba(17,24,39,0.42), transparent)" }} />
                {isActive && (
                  <span style={{ position: "absolute", top: 12, left: 12, zIndex: 1, background: C.accent, color: "white", fontSize: 11, fontWeight: 700, padding: "5px 10px", borderRadius: 999 }}>
                    ACTIVE
                  </span>
                )}
                <div style={{ position: "absolute", top: 10, right: 10, zIndex: 1, display: "flex", gap: 7 }}>
                  <button aria-label={`Share ${plan.title}`} onClick={async e => {
                    e.stopPropagation()
                    setSharingId(plan.id)
                    try {
                      await setMealPlanPublic(plan.id, true)
                      const url = `${window.location.origin}/plan/${plan.id}`
                      await navigator.clipboard.writeText(url)
                      setSharingId(null)
                      showShareToast()
                    } catch {
                      setSharingId(null)
                      alert('Failed to generate link. Please try again.')
                    }
                  }} style={{ width: 32, height: 32, borderRadius: 999, background: "rgba(255,255,255,0.88)", border: "1px solid rgba(255,255,255,0.65)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {sharingId === plan.id
                      ? <div aria-label="Sharing" style={{ width: 12, height: 12, borderRadius: "50%", border: `2px solid ${C.accent}`, borderTopColor: "transparent", animation: "spin 0.7s linear infinite" }} />
                      : <Share2 size={15} aria-hidden="true" style={{ color: C.accentDark }} />
                    }
                  </button>
                  <div ref={openMenuId === plan.id ? menuRef : null} style={{ position: "relative" }}>
                    <button aria-label={`More options for ${plan.title}`} aria-haspopup="menu" aria-expanded={openMenuId === plan.id}
                      onClick={e => { e.stopPropagation(); setOpenMenuId(current => current === plan.id ? null : plan.id) }}
                      style={{ width: 32, height: 32, borderRadius: 999, background: "rgba(255,255,255,0.88)", border: "1px solid rgba(255,255,255,0.65)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
                      <MoreHorizontal size={17} aria-hidden="true" style={{ color: C.txt }} />
                    </button>
                    {openMenuId === plan.id && (
                      <div role="menu" style={{ position: "absolute", top: 38, right: 0, minWidth: 140, padding: 4, borderRadius: 10, background: C.white, boxShadow: "0 8px 24px rgba(0,0,0,0.16)", zIndex: 5 }}>
                        <button role="menuitem" onClick={e => { e.stopPropagation(); setOpenMenuId(null); setDeletingId(plan.id) }}
                          style={{ width: "100%", textAlign: "left", padding: "9px 10px", border: "none", borderRadius: 7, background: "transparent", color: C.red, fontSize: 12, fontWeight: 600, cursor: "pointer" }}>
                          Delete plan
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div style={{ padding: 16, display: "flex", flexDirection: "column", flex: 1, minWidth: 0 }}>
                <p style={{ fontWeight: 700, color: C.txt, fontSize: 14, lineHeight: 1.4, margin: "0 0 10px", display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 2, overflow: "hidden", textOverflow: "ellipsis", minHeight: "2.8em" }}>
                  {plan.title}
                </p>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14, minWidth: 0 }}>
                  <span style={{ flexShrink: 0, fontSize: 11, fontWeight: 600, color: dm.col, background: dm.bg, padding: "3px 9px", borderRadius: 999 }}>{plan.diet}</span>
                  <p style={{ minWidth: 0, margin: 0, fontSize: 11.5, color: C.faint, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {plan.days.length} days · {countMeals(plan.planData)} meals · {new Date(plan.date).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                  </p>
                </div>

                <button onClick={e => {
                  e.stopPropagation()
                  if (isActive) onNav("planner")
                  else setActivatingId(plan.id)
                }}
                  style={{
                    width: "100%", marginTop: "auto", padding: "10px 0", borderRadius: 10,
                    border: isActive ? `1.5px solid ${C.accent}` : "none",
                    background: isActive ? C.white : C.accent,
                    color: isActive ? C.accent : "white",
                    fontSize: 12.5, fontWeight: 700, cursor: "pointer"
                  }}>
                  {isActive ? "View in Meal Planner" : "Use this plan"}
                </button>
              </div>
            </div>
          )
        })}
        <div style={{
          background: "#FAF5FF", borderRadius: 16, border: `2px dashed rgba(198,160,246,0.75)`,
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
          padding: 32, cursor: "pointer", minHeight: 200, transition: "background .15s"
        }}
          onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = "#F3E8FF"}
          onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = "#FAF5FF"}>
          <div style={{
            width: 44, height: 44, borderRadius: 12, background: "rgba(198,160,246,0.18)",
            display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 10
          }}>
            <Plus size={20} style={{ color: C.purple }} />
          </div>
          <p style={{ fontWeight: 700, color: C.purple, fontSize: 13 }}>Save a New Plan</p>
          <p style={{ fontSize: 11, color: C.accent, marginTop: 4 }}>Generate &amp; save a plan</p>
        </div>
      </div>

      {deletingId && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, backdropFilter: "blur(4px)" }} onClick={() => setDeletingId(null)}>
          <div style={{ background: C.white, borderRadius: 24, padding: 32, maxWidth: 400, width: "100%", boxShadow: "0 20px 40px rgba(0,0,0,0.2)", margin: "0 16px" }} onClick={e => e.stopPropagation()}>
            <div style={{ width: 48, height: 48, borderRadius: "50%", background: "#FEF2F2", display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 20 }}>
              <Trash2 size={24} style={{ color: C.red }} />
            </div>
            <h3 style={{ fontSize: 22, fontWeight: 900, color: C.txt, marginBottom: 8 }}>Delete Meal Plan?</h3>
            <p style={{ color: C.muted, fontSize: 14.5, marginBottom: 24, lineHeight: 1.5 }}>
              Are you sure you want to permanently delete this plan? This action cannot be undone.
            </p>
            <div style={{ display: "flex", gap: 12 }}>
              <button onClick={() => setDeletingId(null)} style={{ flex: 1, padding: "14px 0", borderRadius: 14, border: `1px solid ${C.cardBdr}`, background: C.white, color: C.txt, fontWeight: 700, cursor: "pointer", transition: "background .15s" }}
                onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = "#F9FAFB"}
                onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = C.white}>
                Cancel
              </button>
              <button onClick={async () => {
                try {
                  await deleteMealPlan(deletingId)
                  onDeletePlan(deletingId)
                  setDeletingId(null)
                } catch(e) { console.error('Failed to delete plan:', e) }
              }} style={{ flex: 1, padding: "14px 0", borderRadius: 14, border: "none", background: C.red, color: "white", fontWeight: 700, cursor: "pointer", transition: "opacity .15s" }}
                 onMouseEnter={e => (e.currentTarget as HTMLElement).style.opacity = "0.9"}
                 onMouseLeave={e => (e.currentTarget as HTMLElement).style.opacity = "1"}>
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {toastMessage && (
        <div role="status" aria-live="polite" style={{ position: "fixed", left: "50%", bottom: 24, transform: "translateX(-50%)", zIndex: 2000, padding: "10px 18px", borderRadius: 999, background: C.txt, color: C.white, fontSize: 13, fontWeight: 600, boxShadow: "0 8px 24px rgba(0,0,0,0.2)", pointerEvents: "none" }}>
          {toastMessage}
        </div>
      )}

      {activatingId && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, backdropFilter: "blur(4px)" }} onClick={() => setActivatingId(null)}>
          <div style={{ background: C.white, borderRadius: 24, padding: 32, maxWidth: 400, width: "100%", boxShadow: "0 20px 40px rgba(0,0,0,0.2)", margin: "0 16px" }} onClick={e => e.stopPropagation()}>
            <div style={{ width: 48, height: 48, borderRadius: "50%", background: "rgba(198,160,246,0.15)", display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 20 }}>
              <Sparkles size={22} style={{ color: C.accent }} />
            </div>
            <h3 style={{ fontSize: 22, fontWeight: 900, color: C.txt, marginBottom: 8 }}>Switch to this plan?</h3>
            <p style={{ color: C.muted, fontSize: 14.5, marginBottom: 24, lineHeight: 1.5 }}>
              Meal Planner will start showing this plan from today. Your current plan stays saved, so you can always switch back.
            </p>
            <div style={{ display: "flex", gap: 12 }}>
              <button onClick={() => setActivatingId(null)} style={{ flex: 1, padding: "14px 0", borderRadius: 14, border: `1px solid ${C.cardBdr}`, background: C.white, color: C.txt, fontWeight: 700, cursor: "pointer", transition: "background .15s" }}
                onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = "#F9FAFB"}
                onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = C.white}>
                Cancel
              </button>
              <button
                onClick={async () => {
                  setActivatingLoading(true)
                  await onActivatePlan(activatingId)
                  setActivatingLoading(false)
                  setActivatingId(null)
                }}
                disabled={activatingLoading}
                style={{ flex: 1, padding: "14px 0", borderRadius: 14, border: "none", background: C.accent, color: "white", fontWeight: 700, cursor: activatingLoading ? "not-allowed" : "pointer", transition: "opacity .15s", display: "flex", alignItems: "center", justifyContent: "center", gap: 8, opacity: activatingLoading ? 0.7 : 1 }}
                onMouseEnter={e => { if (!activatingLoading) (e.currentTarget as HTMLElement).style.opacity = "0.9" }}
                onMouseLeave={e => { if (!activatingLoading) (e.currentTarget as HTMLElement).style.opacity = "1" }}>
                {activatingLoading ? (
                  <>
                    <svg width="14" height="14" viewBox="0 0 14 14" style={{ animation: 'spin 0.7s linear infinite' }}>
                      <circle cx="7" cy="7" r="5" fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth="2" />
                      <path d="M7 2 A5 5 0 0 1 12 7" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                    Switching...
                  </>
                ) : "Switch Plan"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Saved Recipes ────────────────────────────────────────────────────────────
interface SavedRecipesProps { recipes: Recipe[] }

function RecipeCard({ r, hidden, onHide }: { r: Recipe, hidden: boolean, onHide: (e: React.MouseEvent) => void }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [imageUrl, setImageUrl] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    fetchMealImage(r.title).then(url => { if (active && url) setImageUrl(url) })
    return () => { active = false }
  }, [r.title])

  if (hidden) return null

  const icons: Record<string, React.ElementType> = { Breakfast: Sunrise, Lunch: Sun, Dinner: Moon }
  const Icon = icons[r.type] || Sparkles

  return (
    <div onClick={() => { if(r.rawMeal) navigate(`/recipe/0/${r.type}`, { state: { meal: r.rawMeal, fromDashboard: true, from: location.pathname } }) }}
      style={{
        background: C.white, borderRadius: 20, border: "none", display: "flex", gap: 16, alignItems: "center",
        padding: "16px", cursor: r.rawMeal ? "pointer" : "default", transition: "all .25s cubic-bezier(0.2, 0.8, 0.2, 1)",
        boxShadow: "0 4px 24px rgba(0,0,0,0.03)"
      }}
      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.transform = "translateY(-3px) scale(1.01)"; (e.currentTarget as HTMLElement).style.boxShadow = "0 14px 34px rgba(0,0,0,0.08)" }}
      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.transform = ""; (e.currentTarget as HTMLElement).style.boxShadow = "0 4px 24px rgba(0,0,0,0.03)" }}>
      
      {/* Plated Image */}
      <div style={{
        width: 80, height: 80, borderRadius: "50%", background: imageUrl ? `url(${imageUrl}) center/cover no-repeat` : (MBG[r.type] || "#F3F4F6"),
        display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, overflow: "hidden", position: "relative",
        boxShadow: "0 8px 16px rgba(0,0,0,0.06)"
      }}>
        {!imageUrl && <Icon size={26} style={{ color: "rgba(255,255,255,0.95)" }} />}
      </div>
      
      {/* Content */}
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        <p style={{ fontWeight: 800, fontSize: 15, color: C.txt, lineHeight: 1.2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cleanMealTitle(r.title)}</p>
        
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 10, fontWeight: 700, color: MCOL[r.type] || C.purple, background: MBG[r.type] ? `${MBG[r.type]}20` : "rgba(198,160,246,0.15)", padding: "3px 8px", borderRadius: 999 }}>
            {r.type}
          </span>
        </div>

        <div style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 2 }}>
          <span style={{ fontSize: 11, fontWeight: 800, color: C.txt }}>{r.cal > 0 ? r.cal : '--'} <span style={{color:C.faint, fontWeight:600}}>kcal</span></span>
          {r.rawMeal?.nutrition && (
            <>
              <span style={{ fontSize: 11, fontWeight: 800, color: C.txt }}>{r.rawMeal.nutrition.carbs || 0}<span style={{color:C.faint, fontWeight:600}}>g C</span></span>
              <span style={{ fontSize: 11, fontWeight: 800, color: C.txt }}>{r.rawMeal.nutrition.protein || 0}<span style={{color:C.faint, fontWeight:600}}>g P</span></span>
              <span style={{ fontSize: 11, fontWeight: 800, color: C.txt }}>{r.rawMeal.nutrition.fat || 0}<span style={{color:C.faint, fontWeight:600}}>g F</span></span>
            </>
          )}
        </div>
      </div>

      <button onClick={onHide} style={{ background: "transparent", border: "none", cursor: "pointer", display: "flex", padding: 8, alignSelf: "flex-start", marginTop: -8, marginRight: -8, transition: "transform .15s" }}
        onMouseEnter={e => (e.currentTarget as HTMLElement).style.transform = "scale(1.15)"}
        onMouseLeave={e => (e.currentTarget as HTMLElement).style.transform = ""}>
        <Heart size={14} style={{ color: C.red, fill: C.red }} />
      </button>
    </div>
  )
}

function SavedRecipes({ recipes }: SavedRecipesProps) {
  const [filter, setFilter] = useState("All")
  const [hiddenRecipes, setHiddenRecipes] = useState<string[]>(() => JSON.parse(localStorage.getItem('hiddenRecipes') || '[]'))
  
  const types  = ["All","Breakfast","Lunch","Dinner"]
  const icons: Record<string, React.ElementType> = { All: Sparkles, Breakfast: Sunrise, Lunch: Sun, Dinner: Moon }
  
  const unhidden = recipes.filter(r => !hiddenRecipes.includes(r.title))
  const visible = unhidden.filter(r => filter === "All" || r.type === filter)

  const handleHide = (title: string, e: React.MouseEvent) => {
    e.stopPropagation()
    const newHidden = [...hiddenRecipes, title]
    setHiddenRecipes(newHidden)
    localStorage.setItem('hiddenRecipes', JSON.stringify(newHidden))
  }

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
        <h1 style={{ fontSize: 24, fontWeight: 800, color: C.txt }}>Saved Recipes</h1>
        <span style={{
          fontSize: 12, color: C.muted, background: C.white,
          border: `1px solid ${C.cardBdr}`, padding: "4px 12px", borderRadius: 999
        }}>{visible.length} recipes</span>
      </div>
      <p style={{ color: C.muted, fontSize: 13, marginBottom: 22 }}>
        Your personalized library of hearted recipes
      </p>
      <div style={{ display: "flex", gap: 7, marginBottom: 22 }}>
        {types.map(t => {
          const on = filter === t
          const Icon = icons[t]
          return (
            <button key={t} onClick={() => setFilter(t)} style={{
              display: "flex", alignItems: "center", gap: 5, padding: "6px 14px", borderRadius: 999,
              fontSize: 12.5, fontWeight: on ? 700 : 500,
              border: on ? "none" : `1px solid ${C.cardBdr}`,
              background: on ? C.accentDark : C.white, color: on ? "white" : C.txt,
              cursor: "pointer", fontFamily: "'Plus Jakarta Sans',sans-serif", transition: "all .15s"
            }}>
              <span style={{
                width: 26, height: 26, borderRadius: 999,
                display: "flex", alignItems: "center", justifyContent: "center",
                background: on ? "rgba(255,255,255,0.18)" : "rgba(198,160,246,0.12)",
                border: on ? "1px solid rgba(255,255,255,0.35)" : "1px solid rgba(198,160,246,0.22)"
              }}>
                <Icon size={14} style={{ color: on ? "white" : C.txt }} />
              </span>
              {t}
            </button>
          )
        })}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(290px,1fr))", gap: 16 }}>
        {visible.map(r => <RecipeCard key={r.id} r={r} hidden={false} onHide={(e) => handleHide(r.title, e)} />)}
      </div>
    </div>
  )
}

// ─── Search Results Override ────────────────────────────────────────────
function SearchResults({
  plans,
  recipes,
  query,
}: {
  plans: Plan[]
  recipes: Recipe[]
  query: string
}) {
  const hasAny = plans.length > 0 || recipes.length > 0
  const recipeIcons: Record<string, React.ElementType> = { Breakfast: Sunrise, Lunch: Sun, Dinner: Moon }

  return (
    <div style={{ background: C.white, borderRadius: 20, padding: "18px 18px", border: `1px solid ${C.cardBdr}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 14, marginBottom: 14 }}>
        <div>
          <p style={{ fontSize: 12, color: C.faint, fontWeight: 700, letterSpacing: ".06em", textTransform: "uppercase", marginBottom: 6 }}>
            Search results
          </p>
          <h2 style={{ fontSize: 20, fontWeight: 900, color: C.txt, marginBottom: 4 }}>“{query}”</h2>
          <p style={{ fontSize: 12.5, color: C.muted, fontWeight: 600 }}>
            {plans.length + recipes.length} match{plans.length + recipes.length === 1 ? "" : "es"}
          </p>
        </div>
      </div>

      {!hasAny ? (
        <div style={{ padding: 28, borderRadius: 16, border: `2px dashed ${C.cardBdr}`, textAlign: "center" }}>
          <p style={{ fontWeight: 900, color: C.txt, marginBottom: 6 }}>No matches</p>
          <p style={{ fontSize: 13, color: C.faint }}>Try searching by plan name or recipe type.</p>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 12 }}>
          {plans.length > 0 && (
            <div>
              <p style={{ fontWeight: 900, color: C.txt, marginBottom: 10 }}>Meal Plans</p>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(260px,1fr))", gap: 12 }}>
                {plans.map(p => {
                  const dm = DIET[p.diet] || DIET.Balanced
                  return (
                    <div
                      key={p.id}
                      style={{ background: C.white, borderRadius: 16, padding: 14, border: `1px solid ${C.cardBdr}`, display: "flex", gap: 12, alignItems: "center" }}
                    >
                      <div style={{ width: 42, height: 42, borderRadius: 12, background: dm.bg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                        <dm.icon size={20} style={{ color: dm.col }} />
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ fontSize: 13.5, fontWeight: 900, color: C.txt, marginBottom: 3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.title}</p>
                        <p style={{ fontSize: 12, color: C.faint, fontWeight: 700 }}>{p.diet} · {p.days.length} days</p>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {recipes.length > 0 && (
            <div>
              <p style={{ fontWeight: 900, color: C.txt, marginBottom: 10 }}>Recipes</p>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(290px,1fr))", gap: 16 }}>
                {recipes.map(r => (
                  <RecipeCard key={r.id} r={r} hidden={false} onHide={(e) => { e.stopPropagation() }} />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Generate ─────────────────────────────────────────────────────────────────
interface GenerateProps {
  diet: DietType
  onDietChange: (diet: DietType) => void
  servings: number
  onServingsChange: (servings: number) => void
  groceryItems: string[]
  onItemsDetected: (items: string[], rawText: string) => void
  onItemError: (message: string) => void
  onRemoveItem: (index: number) => void
  isLoading: boolean
  isParsing: boolean
  loadingStep: number
  progressId?: string
  planReady: boolean
  generationComplete: boolean
  onGameOpenChange: (open: boolean) => void
  error: string | null
  aiUnavailable: boolean
  canGenerateMore: boolean
  result: MealPlanResult | null
  onGenerate: (days: number, estimatedMeals: number | null) => void
  onReset: () => void
  onDownload: () => void
  setAuthOpen: (open: boolean) => void
  showToast: (type: 'success' | 'error' | 'info', message: string) => void
  onUpgradeRequired: (trigger: string) => void
  resultRef: React.Ref<HTMLDivElement>
}

function Generate({
  diet, onDietChange, servings, onServingsChange, groceryItems, onItemsDetected, onItemError, onRemoveItem,
  isLoading, isParsing, loadingStep, progressId, planReady, generationComplete, onGameOpenChange, error, aiUnavailable, canGenerateMore,
  result, onGenerate, onReset, onDownload, setAuthOpen, showToast,
  onUpgradeRequired, resultRef
}: GenerateProps) {
  const [hov, setHov] = useState<number | null>(null)
  const [inputMode, setInputMode] = useState<'receipt' | 'typed'>('typed')
  const [planDays, setPlanDays] = useState<number | 'auto'>('auto')
  const capacity = usePlanCapacity(groceryItems)
  const dietCapacityKcal = getDietFilteredTotalKcal(capacity.items, diet) ?? capacity.totalKcal
  const durationOptions = getPlanDurationOptions(groceryItems, servings, dietCapacityKcal)
  const autoDays = durationOptions.autoDays
  const availableDays = durationOptions.availableDays
  const selectedDurationAvailable = durationOptions.options.find(option => option.days === planDays)?.available
  const clampedPlanDays = planDays === 'auto' || selectedDurationAvailable ? planDays : 'auto'
  const selectedDays = clampedPlanDays === 'auto' ? autoDays : clampedPlanDays
  const diets: DietKey[] = ["Balanced", "Keto", "Vegan", "High-Protein", "Mediterranean", "Vegetarian", "Paleo", "Low-Carb"]

  const handleServingsChange = (nextServings: number) => {
    const nextDurationOptions = getPlanDurationOptions(groceryItems, nextServings, dietCapacityKcal)
    if (planDays !== 'auto'
      && !nextDurationOptions.options.find(option => option.days === planDays)?.available) {
      showToast('info', `${planDays}-day plans need more groceries or fewer servings.`)
    }
    onServingsChange(nextServings)
  }

  return (
    <div>
      {!(result && !isLoading) && (
        <>
          <h1 style={{ fontSize: 24, fontWeight: 800, color: C.txt, marginBottom: 6 }}>Generate a Meal Plan</h1>
          <p style={{ color: C.muted, fontSize: 13, marginBottom: 24 }}>Choose how to add groceries, then make the plan yours.</p>
        </>
      )}

      {result && !isLoading ? (
        <div>
          <Results
            ref={resultRef}
            result={result}
            onDownload={onDownload}
            onRegenerate={() => onGenerate(selectedDays, durationOptions.estimatedMeals)}
            setAuthOpen={setAuthOpen}
            showToast={showToast}
            onUpgradeRequired={onUpgradeRequired}
            afterRegenerate={
              <button onClick={onReset} style={{
                background: C.white, color: C.txt, padding: "10px 18px", borderRadius: 999,
                fontWeight: 700, fontSize: 13, border: `1px solid ${C.cardBdr}`, cursor: "pointer"
              }}>
                Create another plan
              </button>
            }
          />
        </div>
      ) : isLoading ? (
        <div className="dashboard-generate-loading-panel" role="status" aria-live="polite" style={{
          background: C.white, borderRadius: 20, border: `1px solid ${C.cardBdr}`, overflow: "hidden"
        }}>
          <Loading
            step={loadingStep}
            compact
            progressId={progressId}
            allowPlayWhileWaiting
            planReady={planReady}
            generationComplete={generationComplete}
            onGameOpenChange={onGameOpenChange}
          />
        </div>
      ) : (
        <>
          <div className="dash-generate-grid" style={{ marginBottom: 16 }}>
            {[
              { Icon: Camera, label: "Upload a Receipt", desc: "Scan a grocery receipt", method: 'receipt' as const },
              { Icon: PencilLine, label: "Type or Paste", desc: "Add groceries from your list", method: 'typed' as const },
            ].map((option, i) => {
              const active = inputMode === option.method
              return (
                <button key={option.method} type="button" onMouseEnter={() => setHov(i)} onMouseLeave={() => setHov(null)}
                  onClick={() => setInputMode(option.method)}
                  aria-pressed={active}
                  style={{
                    background: active ? "#FBF8FF" : C.white, borderRadius: 16,
                    border: `2px solid ${active || hov === i ? C.accent : C.cardBdr}`,
                    padding: "20px 16px", cursor: "pointer", transition: "all .15s", textAlign: "center",
                    fontFamily: "'Plus Jakarta Sans',sans-serif", boxShadow: active ? "0 5px 16px rgba(198,160,246,0.12)" : "none"
                  }}>
                  <span style={{ display: "flex", justifyContent: "center", marginBottom: 10 }}>
                    <option.Icon size={30} style={{ color: C.accent }} />
                  </span>
                  <span style={{ display: "block", fontWeight: 800, color: C.txt, fontSize: 14, marginBottom: 4 }}>{option.label}</span>
                  <span style={{ color: C.muted, fontSize: 12 }}>{option.desc}</span>
                </button>
              )
            })}
          </div>

          <div style={{ background: C.white, borderRadius: 18, padding: 18, border: `1px solid ${C.cardBdr}`, marginBottom: 16 }}>
            <UploadArea
              mode={inputMode}
              analyticsSource="dashboard"
              onItemsDetected={onItemsDetected}
              onError={onItemError}
              disabled={isParsing}
            />
            <GroceryReviewList
              items={groceryItems}
              onRemoveItem={onRemoveItem}
              className="mt-4"
            />
          </div>

          <div style={{ background: C.white, borderRadius: 16, padding: 20, border: `1px solid ${C.cardBdr}`, marginBottom: 16 }}>
            <p style={{ fontWeight: 800, fontSize: 13, color: C.txt, marginBottom: 12 }}>Diet Preference</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
              {diets.map(d => {
                const dm = DIET[d]
                const active = diet === d
                return (
                  <button key={d} type="button" aria-pressed={active} onClick={() => onDietChange(d as DietType)} style={{
                    display: "flex", alignItems: "center", gap: 5, padding: "7px 12px", borderRadius: 999,
                    fontSize: 12, fontWeight: active ? 800 : 600,
                    border: active ? "none" : `1px solid ${C.cardBdr}`,
                    background: active ? C.purple : C.white, color: active ? "white" : C.txt,
                    cursor: "pointer", fontFamily: "'Plus Jakarta Sans',sans-serif", transition: "all .15s"
                  }}>
                    <dm.icon size={15} style={{ color: active ? "white" : dm.col }} />{d}
                  </button>
                )
              })}
            </div>
          </div>

          <div style={{ background: C.white, borderRadius: 16, padding: 18, border: `1px solid ${C.cardBdr}`, marginBottom: 18 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
              <div>
                <label htmlFor="dashboard-plan-duration" style={{ display: "block", fontWeight: 800, fontSize: 13, color: C.txt, marginBottom: 10 }}>
                  Plan Duration
                </label>
                <select id="dashboard-plan-duration" value={clampedPlanDays} onChange={event => setPlanDays(event.target.value === 'auto' ? 'auto' : Number(event.target.value))}
                  style={{ boxSizing: "border-box", width: "100%", maxWidth: "100%", padding: "9px 12px", borderRadius: 10, border: `1px solid ${C.cardBdr}`, color: C.txt, background: C.white }}>
                  <option value="auto">{capacity.isEstimating ? 'Auto' : `Auto (up to ${autoDays} days)`}</option>
                  {durationOptions.options.map(({ days, available }) =>
                    <option key={days} value={days} disabled={!available}>
                      {days} days{available ? '' : ' — unavailable'}
                    </option>
                  )}
                </select>
                {availableDays.length < 3 && (
                  <p style={{ color: C.faint, fontSize: 11, lineHeight: 1.5, margin: "8px 0 0" }}>Greyed-out durations need more groceries or fewer servings.</p>
                )}
              </div>
              <div>
                <label htmlFor="dashboard-plan-servings" style={{ display: "block", fontWeight: 800, fontSize: 13, color: C.txt, marginBottom: 10 }}>
                  Servings
                </label>
                <select id="dashboard-plan-servings" value={servings} onChange={event => handleServingsChange(Number(event.target.value))}
                  style={{ boxSizing: "border-box", width: "100%", maxWidth: "100%", padding: "9px 12px", borderRadius: 10, border: `1px solid ${C.cardBdr}`, color: C.txt, background: C.white }}>
                  {[1, 2, 3, 4, 5, 6].map(count => <option key={count} value={count}>{count}</option>)}
                </select>
                <p style={{ color: C.faint, fontSize: 11, margin: "8px 0 0" }}>Applies to every meal.</p>
              </div>
            </div>
          </div>

          {error && <p role="alert" style={{ padding: 12, background: "#FEF2F2", color: C.red, borderRadius: 10, fontSize: 13, marginBottom: 14 }}>{error}</p>}
          {aiUnavailable && (
            <div role="alert" style={{ padding: 16, background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: 12, marginBottom: 14 }}>
              <p style={{ margin: "0 0 10px", color: C.txt, fontSize: 13 }}>Meal generation is temporarily unavailable.</p>
              <button type="button" onClick={() => onGenerate(selectedDays, durationOptions.estimatedMeals)} style={{ border: 0, background: "transparent", color: C.accentDark, fontWeight: 800, cursor: "pointer", padding: 0 }}>Try again</button>
            </div>
          )}
          {!canGenerateMore && (
            <p style={{ color: C.muted, fontSize: 12, marginBottom: 12 }}>Your free generation has been used. Generate again to open upgrade options.</p>
          )}
          <button type="button" disabled={!groceryItems.length} onClick={() => onGenerate(selectedDays, durationOptions.estimatedMeals)}
            style={{
              background: groceryItems.length ? C.accent : "#D8C6ED", color: "white", padding: "12px 24px", borderRadius: 999,
              fontWeight: 800, fontSize: 14, border: "none", cursor: groceryItems.length ? "pointer" : "not-allowed",
              display: "flex", alignItems: "center", gap: 8, fontFamily: "'Plus Jakarta Sans',sans-serif",
              boxShadow: groceryItems.length ? "0 4px 14px rgba(198,160,246,0.4)" : "none"
            }}>
            <Sparkles size={16} /> Generate Meal Plan
          </button>
        </>
      )}
    </div>
  )
}

// ─── Profile ──────────────────────────────────────────────────────────────────
interface ProfileProps { user: UserData; plans: Plan[] }

function Profile({ user, plans }: ProfileProps) {
  const { signOut } = useAuth()
  const totalDays = plans.reduce((a, p) => a + p.days.length, 0)
  const diets = Array.from(new Set(plans.map(p => p.diet))).filter(d => DIET[d])
  return (
    <div style={{ maxWidth: 560 }}>
      <h1 style={{ fontSize: 24, fontWeight: 800, color: C.txt, marginBottom: 20 }}>Profile</h1>
      <div style={{
        background: C.white, borderRadius: 22, boxShadow: "0 4px 20px rgba(0,0,0,0.03)",
        padding: "22px", marginBottom: 12, display: "flex", alignItems: "center", gap: 18
      }}>
        <div style={{ position: "relative" }}>
          <UserAvatar userData={user} size={68} fontSize={28} />
          <div style={{
            position: "absolute", bottom: -2, right: -2, width: 22, height: 22,
            borderRadius: 8, background: C.green, display: "flex", alignItems: "center",
            justifyContent: "center", border: "2px solid white", boxShadow: "0 2px 8px rgba(0,0,0,0.1)"
          }}>
            <span style={{ fontSize: 10, color: "white", fontWeight: 800 }}>✓</span>
          </div>
        </div>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 3 }}>
            <p style={{ fontWeight: 700, fontSize: 18, color: C.txt, letterSpacing: "-0.01em" }}>{user.name}</p>
            <PlanBadge size="sm" showIcon={false} />
          </div>
          <p style={{ color: C.muted, fontSize: 13 }}>{user.email}</p>
          <p style={{ color: C.faint, fontSize: 11, marginTop: 3 }}>Member since {user.joined}</p>
        </div>
      </div>
      <div className="dash-stats-grid" style={{ marginBottom: 12 }}>
        {[
          { label: "Saved Plans", value: plans.length, Icon: ClipboardList },
          { label: "Days Planned", value: totalDays, Icon: CalendarDays },
          { label: "Diets Tried", value: diets.length, Icon: Sparkles },
        ].map((s, i) => (
          <div key={i} style={{
            background: C.white, borderRadius: 18, padding: "16px 20px",
            boxShadow: "0 4px 16px rgba(0,0,0,0.02)", textAlign: "center"
          }}>
            <div style={{ marginBottom: 6 }}>
              <s.Icon size={20} style={{ color: C.accentDark }} />
            </div>
            <p style={{ fontWeight: 700, fontSize: 24, color: C.txt, lineHeight: 1, letterSpacing: "-1px" }}>{s.value}</p>
            <p style={{ fontSize: 11, color: C.faint, marginTop: 4, fontWeight: 500 }}>{s.label}</p>
          </div>
        ))}
      </div>
      <div style={{
        background: C.white, borderRadius: 20, boxShadow: "0 4px 20px rgba(0,0,0,0.03)",
        padding: "20px 24px", marginBottom: 12
      }}>
        <p style={{ fontWeight: 700, fontSize: 14, color: C.txt, marginBottom: 14 }}>Account Details</p>
        {([{ label: "Full Name", value: user.name }, { label: "Email", value: user.email },
        { label: "Member Since", value: user.joined }] as { label: string; value: string }[]).map((f, i, arr) => (
          <div key={i} style={{
            display: "flex", justifyContent: "space-between", alignItems: "center",
            padding: "10px 0", borderBottom: i < arr.length - 1 ? `1px solid ${C.cardBdr}` : "none"
          }}>
            <span style={{ color: C.muted, fontSize: 13 }}>{f.label}</span>
            <span style={{ color: C.txt, fontSize: 13, fontWeight: 600 }}>{f.value}</span>
          </div>
        ))}
      </div>
      <div style={{
        background: C.white, borderRadius: 20, boxShadow: "0 4px 20px rgba(0,0,0,0.03)",
        padding: "20px 24px", marginBottom: 12
      }}>
        <p style={{ fontWeight: 700, fontSize: 14, color: C.txt, marginBottom: 14 }}>Diets You've Tried</p>
        <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
          {diets.map(d => {
            const dm = DIET[d] || DIET.Balanced
            return (
              <span key={d} style={{
                display: "inline-flex", alignItems: "center", gap: 4,
                fontSize: 12, fontWeight: 600, color: dm.col, background: dm.bg,
                padding: "5px 12px", borderRadius: 999
              }}>
                <dm.icon size={14} style={{ color: dm.col }} />{d}
              </span>
            )
          })}
        </div>
      </div>
      <div style={{ background: "#FFF5F5", borderRadius: 16, border: "1px solid #FECACA", padding: "18px 20px" }}>
        <p style={{ fontWeight: 700, fontSize: 13, color: C.red, marginBottom: 2 }}>Sign Out</p>
        <p style={{ fontSize: 12, color: "#f87171", marginBottom: 12 }}>You'll be returned to the Edible home page.</p>
        <button 
          onClick={signOut}
          style={{
            background: "#FEE2E2", border: "1px solid #FECACA", color: C.red,
            padding: "8px 18px", borderRadius: 9, fontWeight: 600, fontSize: 13, cursor: "pointer",
            fontFamily: "'Plus Jakarta Sans',sans-serif"
          }}
        >Sign Out</button>
      </div>
    </div>
  )
}

// ─── Root Dashboard ───────────────────────────────────────────────────────────
export default function EdibleDashboard(generateProps: GenerateProps) {
  const navigate = useNavigate()
  const { user, isLoading: authLoading, isInitialized, isLoading, signOut } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const VALID_VIEWS: NavId[] = ["overview", "planner", "plans", "recipes", "generate", "profile"]
  const [view, setView] = useState<NavId>(() => {
    const v = searchParams.get("view") as NavId | null
    return v && VALID_VIEWS.includes(v) ? v : "overview"
  })
  const [search, setSearch] = useState("")
  const [showDrop, setShowDrop] = useState(false)
  const [plans, setPlans] = useState<Plan[]>([])
  const [isLoadingPlans, setIsLoadingPlans] = useState(true)
  const [userData, setUserData] = useState<UserData>(DEFAULT_USER_DATA)
  const [isLoadingUser, setIsLoadingUser] = useState(true)
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(() => searchParams.get("plan"))
  const [savedRecipes, setSavedRecipes] = useState<SavedRecipe[]>([])
  const [draft, setDraft] = useState<PlanDraft | null>(null)
  const [isSavingDraft, setIsSavingDraft] = useState(false)
  const [isLoadingSaved, setIsLoadingSaved] = useState(true)
  const [pricingOpen, setPricingOpen] = useState(false)
  const [pricingTrigger, setPricingTrigger] = useState('')
  const [showOnboarding, setShowOnboarding] = useState(false)
  const [onboardingStep, setOnboardingStep] = useState(0)
  const bellRef = useRef<HTMLDivElement>(null)
  const plannerNavRef = useRef<HTMLButtonElement>(null)

  const activePlans = plans.filter(plan => isPlanActive(plan))

  useEffect(() => {
    if (!user) {
      setDraft(null)
      return
    }

    const refreshDraft = () => setDraft(readPlanDraft(user.id))
    const handleStorage = (event: StorageEvent) => {
      if (event.key === getPlanDraftKey(user.id)) refreshDraft()
    }
    refreshDraft()
    window.addEventListener(PLAN_DRAFT_CHANGE_EVENT, refreshDraft)
    window.addEventListener("storage", handleStorage)
    return () => {
      window.removeEventListener(PLAN_DRAFT_CHANGE_EVENT, refreshDraft)
      window.removeEventListener("storage", handleStorage)
    }
  }, [user?.id])

  useEffect(() => {
    if (!user || !draft) return
    const expiresAt = Date.parse(draft.createdAt) + PLAN_DRAFT_MAX_AGE_MS
    const timer = window.setTimeout(() => setDraft(readPlanDraft(user.id)), Math.max(0, expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [user?.id, draft?.createdAt])

  const handleUseDraft = async () => {
    if (!user || !draft || isSavingDraft) return
    setIsSavingDraft(true)
    try {
      const saved = await saveGeneratedMealPlan(draft.result, draft.title)
      const savedPlan = transformMealPlan(saved)
      const nextPlans = [savedPlan, ...plans.filter(plan => plan.id !== savedPlan.id)]
      dashboardCache[user.id] = { ...dashboardCache[user.id], plans: nextPlans }
      setPlans(nextPlans)
      setSelectedPlanId(savedPlan.id)
      clearPlanDraft(user.id)
      setDraft(null)
      generateProps.showToast("success", "Meal plan saved and activated.")
    } catch (error) {
      console.error("Failed to save plan draft:", error)
      generateProps.showToast("error", "Failed to save meal plan. Please try again.")
    } finally {
      setIsSavingDraft(false)
    }
  }

  const handleDismissDraft = () => {
    if (!user || !draft || !window.confirm("Dismiss this unsaved plan?")) return
    clearPlanDraft(user.id)
    setDraft(null)
  }

  const handleDeletePlan = (id: string) => {
    setPlans(prev => prev.filter(p => p.id !== id))
    if (selectedPlanId === id) {
      setSelectedPlanId(null)
    }
  }

  const handleActivatePlan = async (id: string): Promise<void> => {
    try {
      const now = new Date().toISOString()
      await updateMealPlan(id, { activated_at: now })
      setPlans(prev => prev.map(p => p.id === id ? { ...p, activatedAt: now } : p))
      setSelectedPlanId(id)
      track(Events.PLAN_SWITCHED, { planId: id })
    } catch (e) {
      console.error('Failed to activate plan:', e)
    }
  }

  // Fetch user data from Supabase on mount
  useEffect(() => {
    const fetchUserData = async () => {
      if (!user || authLoading) return
      const cached = dashboardCache[user.id]
      if (cached?.userData) {
        setUserData(cached.userData)
      } else {
        setIsLoadingUser(true)
      }
      try {
        const profile = await getProfile()
        const avatarUrl = user.user_metadata?.avatar_url as string | undefined
        const nextUserData: UserData = profile
          ? {
              name: user.user_metadata?.full_name || profile.name || user.email?.split('@')[0] || 'User',
              email: profile.email || user.email || '',
              joined: profile.joined || new Date().toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
              avatarUrl,
            }
          : {
              name: user.user_metadata?.full_name || user.email?.split('@')[0] || 'User',
              email: user.email || '',
              joined: new Date().toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
              avatarUrl: user.user_metadata?.avatar_url as string | undefined,
            }
        dashboardCache[user.id] = { ...dashboardCache[user.id], userData: nextUserData }
        setUserData(nextUserData)
      } catch (error) {
        console.error('Failed to load user profile:', error)
        const fallbackUserData: UserData = {
          name: user.user_metadata?.full_name || user.email?.split('@')[0] || 'User',
          email: user.email || '',
          joined: new Date().toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
          avatarUrl: user.user_metadata?.avatar_url as string | undefined,
        }
        setUserData(fallbackUserData)
      } finally {
        setIsLoadingUser(false)
      }
    }

    fetchUserData()
  }, [user, authLoading])

  // Fetch meal plans from Supabase on mount
  useEffect(() => {
    const fetchPlans = async () => {
      if (!user || authLoading) return
      const cached = dashboardCache[user.id]
      if (cached?.plans) {
        setPlans(cached.plans)
        if (cached.plans.length > 0 && !selectedPlanId) {
          const mostRecentlyActivated = [...cached.plans].sort((a, b) =>
            new Date(b.activatedAt).getTime() - new Date(a.activatedAt).getTime()
          )[0]
          setSelectedPlanId(mostRecentlyActivated.id)
        }
      } else {
        setIsLoadingPlans(true)
      }
      try {
        const mealPlans = await getUserMealPlans()

        const transformedPlans = mealPlans.map(transformMealPlan)

        dashboardCache[user.id] = { ...dashboardCache[user.id], plans: transformedPlans }
        setPlans(transformedPlans)
        if (transformedPlans.length > 0 && !selectedPlanId) {
          const mostRecentlyActivated = [...transformedPlans].sort((a, b) =>
            new Date(b.activatedAt).getTime() - new Date(a.activatedAt).getTime()
          )[0]
          setSelectedPlanId(mostRecentlyActivated.id)
        }
      } catch (error) {
        console.error('Failed to load meal plans:', error)
        setPlans([]) // Show empty state, no mock data
      } finally {
        setIsLoadingPlans(false)
      }
    }

    fetchPlans()
  }, [user, authLoading])

  useEffect(() => {
    if (!user || isLoadingPlans) return
    const key = `edible_onboarding_done_${user.id}`
    if (!localStorage.getItem(key)) {
      setTimeout(() => setShowOnboarding(true), 800)
    }
  }, [user, isLoadingPlans])

  const finishOnboarding = () => {
    if (user) localStorage.setItem(`edible_onboarding_done_${user.id}`, 'true')
    setShowOnboarding(false)
    setOnboardingStep(0)
  }

  const nextOnboardingStep = () => {
    if (onboardingStep < 2) {
      setOnboardingStep(s => s + 1)
    } else {
      finishOnboarding()
    }
  }

  // Fetch saved recipes from Supabase on mount
  useEffect(() => {
    const fetchSaved = async () => {
      if (!user || authLoading) return
      const cached = dashboardCache[user.id]
      if (cached?.savedRecipes) {
        setSavedRecipes(cached.savedRecipes)
      } else {
        setIsLoadingSaved(true)
      }
      try {
        const recipes = await getUserSavedRecipes()
        dashboardCache[user.id] = { ...dashboardCache[user.id], savedRecipes: recipes }
        setSavedRecipes(recipes)
      } catch (error) {
        console.error('Failed to load saved recipes:', error)
      } finally {
        setIsLoadingSaved(false)
      }
    }
    fetchSaved()
  }, [user, authLoading])

  // Redirect if not authenticated (only after initialization)
  useEffect(() => {
    // Add a small grace period — auth state can flicker on first load
    // isLoading check prevents redirect during the initial auth resolution
    if (isInitialized && !isLoading && !user) {
      navigate('/')
    }
  }, [user, isInitialized, isLoading, navigate])

  const query = search.trim().toLowerCase()
  const showSearch = query.length > 1
  const openedPlan = plans.find(plan => plan.id === searchParams.get("open"))

  const matchedPlans = showSearch
    ? plans.filter(p => p.title.toLowerCase().includes(query) || p.diet.toLowerCase().includes(query))
    : []
  const userRecipes = extractRecipesFromPlans(plans)
  const matchedRecipes = showSearch
    ? userRecipes.filter(r => r.title.toLowerCase().includes(query) || r.type.toLowerCase().includes(query))
    : []

  const results = showSearch
    ? [
      ...matchedPlans.map(p => ({ type: "plan" as const, label: p.title, sub: `${p.diet} · ${p.days.length} days`, nav: "plans" as NavId })),
      ...matchedRecipes.map(r => ({ type: "recipe" as const, label: cleanMealTitle(r.title), sub: `${r.type} · ${r.cal} kcal`, nav: "recipes" as NavId })),
    ]
    : []

  const go = (id: NavId) => {
    if (id === "logout") { signOut(); return }
    setView(id); setSearch(""); setShowDrop(false)
    if (searchParams.has("open")) {
      const params = new URLSearchParams(searchParams)
      params.delete("open")
      params.set("view", id)
      setSearchParams(params, { replace: true })
    }
  }

  const openSavedPlan = (id: string) => {
    const params = new URLSearchParams(searchParams)
    params.set("view", "plans")
    params.set("open", id)
    setSearchParams(params)
  }

  const returnToSavedPlans = () => {
    const params = new URLSearchParams(searchParams)
    params.set("view", "plans")
    params.delete("open")
    setSearchParams(params, { replace: true })
  }

  // Persist the active dashboard view + selected plan in the URL. Navigating
  // /dashboard -> /recipe -> /dashboard remounts this page, so without this the
  // back button would always reset to the Overview tab. With the param in the
  // URL, the remount restores the exact screen the user left from.
  useEffect(() => {
    const params = new URLSearchParams(searchParams)
    params.set("view", view)
    if (selectedPlanId) params.set("plan", selectedPlanId)
    else params.delete("plan")
    setSearchParams(params, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, selectedPlanId])

  useEffect(() => {
    const urlView = searchParams.get("view") as NavId | null
    setView(urlView && VALID_VIEWS.includes(urlView) ? urlView : "overview")
  }, [searchParams])

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap');
        *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
        body,button,input{font-family:'Plus Jakarta Sans',sans-serif}
        ::-webkit-scrollbar{width:4px}::-webkit-scrollbar-thumb{background:#E5E7EB;border-radius:4px}
        @keyframes spin { to { transform: rotate(360deg); } }
        .dashboard-home-btn{transition:all .15s ease}
        .dashboard-home-btn:hover{
          background:rgba(181,141,245,0.14);
          transform:translateY(-1px);
          border-color:${C.accentDark};
        }
        .dash-planner-calories-card {
          background: ${C.white};
          border-radius: 20px;
          padding: 20px;
          box-shadow: 0 4px 20px rgba(0,0,0,0.03);
          margin-bottom: 12px;
          text-align: center;
        }
        .dash-overview-calories-row {
          display: flex;
          align-items: center;
          gap: 16px;
        }
        .dash-day-btn {
          flex: 1 0 auto;
          min-width: 46px;
          display: flex;
          flex-direction: column;
          align-items: center;
          padding: 10px 4px;
          border-radius: 16px;
          cursor: pointer;
          transition: all .15s;
        }
        .dash-day-strip {
          background: #FAF5FF;
          border-radius: 20px;
          padding: 10px 8px;
          border: 1px solid rgba(198,160,246,0.25);
          margin-bottom: 18px;
          display: flex;
          gap: 6px;
          overflow-x: auto;
          scrollbar-width: none;
          -ms-overflow-style: none;
          -webkit-overflow-scrolling: touch;
        }
        .dash-day-strip::-webkit-scrollbar {
          display: none;
        }
        .dash-planner-date-header {
          font-weight: 700;
          font-size: 14px;
          color: ${C.txt};
        }
        .dash-add-meal-btn {
          display: flex;
          align-items: center;
          gap: 5px;
          background: linear-gradient(135deg, ${C.accentDark}, ${C.accent});
          color: white;
          border: none;
          border-radius: 8px;
          padding: 6px 14px;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
          font-family: 'Plus Jakarta Sans', sans-serif;
          box-shadow: 0 4px 14px rgba(198,160,246,0.4);
          transition: all .15s;
        }
        /* Mobile layout overrides */
        .desktop-sidebar { display: flex; }
        .mobile-bottom-nav { display: none; }
        .dashboard-main { padding: 16px 28px 32px 28px; flex: 1; overflow-y: auto; overflow-x: hidden; }
        .dash-header-search { flex: 1; max-width: 320px; min-width: 0; }
        .dash-stats-grid { display: grid; grid-template-columns: repeat(3,1fr); gap: 10px; }
        .dash-two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
        .dash-planner-grid { display: grid; grid-template-columns: 1fr 250px; gap: 14px; }
        .dash-generate-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
        .dashboard-generate-loading-panel { height: 390px; }
        .dash-draft-card { min-width: 0; }
        .dash-draft-content { min-width: 0; }
        .dash-draft-actions { width: max-content; }
        @media (max-width: 768px) {
          .desktop-sidebar { display: none !important; }
          .mobile-bottom-nav { 
            display: flex !important; position: fixed; bottom: 0; left: 0; right: 0;
            background: rgba(255,255,255,0.92); backdrop-filter: blur(12px);
            border-top: 1px solid rgba(0,0,0,0.04); z-index: 1000;
            justify-content: space-around; padding: 10px 8px 20px 8px;
            box-shadow: 0 -8px 30px rgba(0,0,0,0.03);
          }
          /* On mobile: allow natural vertical scroll, but stay clipped horizontally */
          .dashboard-root { height: auto !important; min-height: 100dvh !important; overflow-x: hidden !important; overflow-y: visible !important; width: 100% !important; }
          .dashboard-col { height: auto !important; overflow-x: hidden !important; overflow-y: visible !important; min-width: 0 !important; width: 100% !important; }
          .dashboard-main { 
            padding: 14px 12px 100px 12px !important;
            overflow-y: visible !important;
            overflow-x: hidden !important;
            flex: 1 1 auto !important;
            min-width: 0 !important;
            width: 100% !important;
            min-height: 0 !important;
          }
          .dash-header-search { display: none; }
          .dash-stats-grid { grid-template-columns: repeat(3,1fr); gap: 8px; }
          .dash-two-col { grid-template-columns: 1fr !important; }
          .dash-planner-grid { grid-template-columns: 1fr !important; }
          .dash-generate-grid { grid-template-columns: 1fr !important; }
          .dashboard-generate-loading-panel {
            height: auto !important;
            min-height: calc(100dvh - 170px);
            display: flex;
            align-items: center;
            justify-content: center;
          }
          .dash-header { padding: 0 12px !important; gap: 8px !important; }
          .dash-overview-card { padding: 18px 16px 24px !important; }
          .dash-stat-card { padding: 12px 14px !important; }
          .dash-stat-value { font-size: 22px !important; }
          .dash-meal-item { padding: 8px 0 !important; }
          .dash-plan-card { padding: 14px !important; }
          .dash-recipe-card { padding: 12px !important; flex-direction: column !important; align-items: flex-start !important; gap: 12px !important; }
          .dash-recipe-img { width: 100% !important; height: 100px !important; border-radius: 12px !important; }
          .dash-search-input { font-size: 12px !important; padding: 6px 10px !important; }
          .dash-home-btn { font-size: 11px !important; padding: 5px 10px !important; }
          .dash-planner-calories-card, .dash-calories-card {
            padding: 12px !important;
          }
          .dash-planner-grid > div:first-child {
            min-width: 0 !important;
            overflow: hidden !important;
          }
          .dash-planner-grid > div:first-child p {
            overflow: hidden !important;
            text-overflow: ellipsis !important;
          }
        }
        @media (max-width: 500px) {
          .dash-overview-calories-row {
            flex-direction: row !important;
            align-items: center !important;
            text-align: left !important;
            gap: 14px !important;
          }
          .dash-overview-ring-wrapper {
            width: 90px !important;
            height: 90px !important;
            flex-shrink: 0 !important;
          }
          .dash-overview-calories-row > div {
            display: flex;
            flex-direction: column;
            align-items: flex-start !important;
          }
          .dash-overview-calories-row .macro-badges-container {
            justify-content: flex-start !important;
            gap: 4px !important;
          }
        }
        @media (max-width: 480px) {
          .dash-stats-grid { grid-template-columns: repeat(3,1fr); gap: 6px; }
          .dash-stat-value { font-size: 20px !important; }
          .dash-overview-title { font-size: 22px !important; }
          .dash-section-title { font-size: 18px !important; }
          .dash-card-title { font-size: 13px !important; }
          .dash-card-subtitle { font-size: 11px !important; }
          .dash-draft-card { gap: 10px !important; padding: 12px !important; }
          .dash-draft-photo { width: 72px !important; height: 72px !important; border-radius: 12px !important; }
          .dash-draft-content { gap: 5px !important; }
          .dash-draft-content > p:first-child { font-size: 13px !important; }
          .dash-draft-content > p:nth-child(2) { font-size: 11px !important; }
          .dash-draft-actions { gap: 6px !important; }
          .dash-draft-actions button { min-height: 36px !important; padding: 8px 9px !important; font-size: 11px !important; }
          .dash-day-btn {
            border-radius: 10px !important;
            padding: 8px 2px !important;
            min-width: 40px !important;
          }
          .dash-day-strip {
            border-radius: 12px !important;
            padding: 8px 6px !important;
            margin-bottom: 12px !important;
            gap: 4px !important;
          }
          .dash-planner-date-header {
            font-size: 12px !important;
          }
          .dash-add-meal-btn {
            padding: 5px 8px !important;
            font-size: 11px !important;
            gap: 3px !important;
          }
        }
        @media (max-width: 380px) {
          .dash-stats-grid { grid-template-columns: repeat(3,1fr); gap: 4px; }
          .dash-stat-label { font-size: 9px !important; }
        }
      `}</style>
      <div className="dashboard-root" style={{
        display: "flex", height: "100vh", overflow: "hidden",
        fontFamily: "'Plus Jakarta Sans',sans-serif", background: C.bg
      }}>
        <Sidebar active={view} onNav={go} userData={userData} hasDraft={Boolean(draft)} />
        <div className="dashboard-col" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <header className="dash-header" style={{
            position: "relative", zIndex: 50,
            height: 56, background: "rgba(245,243,239,0.92)", backdropFilter: "blur(10px)",
            borderBottom: "1px solid #EDE9E2", display: "flex", alignItems: "center",
            padding: "0 24px", gap: 12, flexShrink: 0
          }}>
            {/* Back to home */}
            <button
              className="dash-home-btn dashboard-home-btn"
              onClick={() => navigate("/")}
              style={{
                fontSize: 12, fontWeight: 600, color: C.muted, background: "transparent", border: `1px solid ${C.cardBdr}`,
                borderRadius: 8, padding: "5px 12px", cursor: "pointer", whiteSpace: "nowrap",
                fontFamily: "'Plus Jakarta Sans',sans-serif", transition: "all .15s ease"
              }}
            >
              ← Home
            </button>
            <div className="dash-header-search" style={{ position: "relative" }}>
              <div className="dash-search-input" style={{
                display: "flex", alignItems: "center", gap: 8, background: C.white,
                borderRadius: 10, padding: "7px 12px",
                border: `1px solid ${showDrop && search ? C.accent : C.cardBdr}`
              }}>
                <Search size={13} style={{ color: C.faint, flexShrink: 0 }} />
                <input value={search}
                  onChange={e => { setSearch(e.target.value); setShowDrop(true) }}
                  onFocus={() => setShowDrop(true)}
                  onBlur={() => setTimeout(() => setShowDrop(false), 200)}
                  placeholder="Search plans and recipes…"
                  style={{ border: "none", outline: "none", fontSize: 13, background: "transparent", color: C.txt, width: "100%" }} />
                {search && (
                  <button onClick={() => setSearch("")}
                    style={{ background: "none", border: "none", cursor: "pointer", color: C.faint, padding: 0, display: "flex" }}>
                    <X size={11} />
                  </button>
                )}
              </div>
              {showDrop && results.length > 0 && (
                <div style={{
                  position: "absolute", top: "calc(100% + 6px)", left: 0, right: 0,
                  background: C.white, borderRadius: 12, border: `1px solid ${C.cardBdr}`,
                  boxShadow: "0 8px 24px rgba(0,0,0,0.1)", zIndex: 100, overflow: "hidden"
                }}>
                  {results.map((r, i) => (
                    <div key={i} onClick={() => { setShowDrop(false) }}
                      style={{
                        padding: "10px 14px", display: "flex", gap: 10, alignItems: "center",
                        cursor: "pointer", borderBottom: i < results.length - 1 ? `1px solid ${C.cardBdr}` : "none"
                      }}
                      onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = "#F9F8F6"}
                      onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = "transparent"}>
                      <span style={{
                        width: 28, height: 28, borderRadius: 999,
                        background: "rgba(198,160,246,0.12)",
                        border: "1px solid rgba(198,160,246,0.22)",
                        display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0
                      }}>
                        {r.type === "plan" ? (
                          <ClipboardList size={14} style={{ color: C.accent }} />
                        ) : (
                          <UtensilsCrossed size={14} style={{ color: C.accent }} />
                        )}
                      </span>
                      <div>
                        <p style={{ fontSize: 13, fontWeight: 600, color: C.txt }}>{r.label}</p>
                        <p style={{ fontSize: 11, color: C.faint }}>{r.sub}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {showDrop && search.length > 1 && results.length === 0 && (
                <div style={{
                  position: "absolute", top: "calc(100% + 6px)", left: 0, right: 0,
                  background: C.white, borderRadius: 12, border: `1px solid ${C.cardBdr}`,
                  boxShadow: "0 8px 24px rgba(0,0,0,0.1)", zIndex: 100, padding: 16, textAlign: "center"
                }}>
                  <p style={{ fontSize: 13, color: C.faint }}>No results for "{search}"</p>
                </div>
              )}
            </div>
            <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10 }}>
              <NotificationBell 
                plans={activePlans} 
                onNav={go} 
                onUpgrade={(trigger) => { setPricingTrigger(trigger); setPricingOpen(true) }}
                selectedPlanId={selectedPlanId}
              />
              <div onClick={() => go("profile")} style={{ cursor: "pointer" }}>
                <UserAvatar userData={userData} size={34} fontSize={14} />
              </div>
            </div>
          </header>
          <main className="dashboard-main" style={{ flex: 1, overflowY: "auto" }}>
            <div style={{ maxWidth: 860, margin: "0 auto" }}>
              {view === "plans" && searchParams.get("open") ? (
                <SavedPlanPage
                  plan={openedPlan}
                  isLoading={isLoadingPlans}
                  isActive={Boolean(openedPlan && openedPlan.id === selectedPlanId && isPlanActive(openedPlan))}
                  onBack={returnToSavedPlans}
                  onActivate={handleActivatePlan}
                  onViewPlanner={() => go("planner")}
                  onUpgradeRequired={trigger => { setPricingTrigger(trigger); setPricingOpen(true) }}
                />
              ) : showSearch ? (
                <SearchResults plans={matchedPlans} recipes={matchedRecipes} query={search.trim()} />
              ) : (
                <>
                  {view === "overview" && (
                    <Overview 
                      plans={activePlans} 
                      savedPlans={plans}
                      savedRecipesCount={savedRecipes.length}
                      isLoadingPlans={isLoadingPlans}
                      onNav={go} 
                      onOpenPlan={openSavedPlan}
                      userData={userData} 
                      draft={draft}
                      isSavingDraft={isSavingDraft}
                      onUseDraft={() => { void handleUseDraft() }}
                      onDismissDraft={handleDismissDraft}
                      selectedPlanId={selectedPlanId} 
                    />
                  )}
                  {view === "planner" && (
                    <MealPlanner
                      plans={activePlans}
                      selectedPlanId={selectedPlanId}
                    />
                  )}
                  {view === "plans" && (
                    <SavedPlans 
                      plans={plans} 
                      activePlanId={selectedPlanId} 
                      onActivatePlan={handleActivatePlan} 
                      onDeletePlan={handleDeletePlan}
                      onNav={go}
                      onOpenPlan={openSavedPlan}
                    />
                  )}
                  {view === "recipes" && (
                    <SavedRecipes 
                      recipes={savedRecipes.map(sr => ({
                        id: sr.id,
                        title: sr.recipe_title,
                        type: sr.meal_type,
                        time: sr.recipe_data?.totalTime || 0,
                        cal: sr.recipe_data?.nutrition?.calories || 0,
                        rawMeal: sr.recipe_data
                      }))} 
                    />
                  )}
                  {view === "generate" && <Generate {...generateProps} />}
                  {view === "profile" && <Profile user={userData} plans={plans} />}
                </>
              )}
            </div>
          </main>
          
          <div className="mobile-bottom-nav">
            {[
              { id: "overview" as NavId, icon: LayoutDashboard, label: "Overview" },
              { id: "planner" as NavId, icon: Calendar, label: "Planner" },
              { id: "plans" as NavId, icon: BookmarkCheck, label: "Plans" },
              { id: "recipes" as NavId, icon: Heart, label: "Recipes" },
              { id: "generate" as NavId, icon: Sparkles, label: "Generate" }
            ].map(item => {
              const on = view === item.id
              return (
                <button key={item.id} onClick={() => go(item.id)}
                  style={{
                    display: "flex", flexDirection: "column", alignItems: "center", gap: 3,
                    background: "none", border: "none", color: on ? C.accentDark : C.faint,
                    transition: "color .15s ease", cursor: "pointer", width: 60
                  }}>
                  <div style={{
                    padding: "6px 14px", borderRadius: 16, background: on ? "rgba(198,160,246,0.15)" : "transparent",
                    transition: "all .2s cubic-bezier(0.2, 0.8, 0.2, 1)"
                  }}>
                    <item.icon size={20} style={{ transition: "color .2s" }} />
                  </div>
                  <span style={{ fontSize: 10, fontWeight: on ? 700 : 600, color: on ? C.accentDark : C.muted }}>
                    {item.label}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
      <PricingModal
        isOpen={pricingOpen}
        onClose={() => setPricingOpen(false)}
        pricingTrigger={pricingTrigger}
      />
      {showOnboarding && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 200, pointerEvents: 'none' }}>
          <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.45)', pointerEvents: 'auto' }} onClick={finishOnboarding} />

          {onboardingStep === 0 && (
            <div style={{
              position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%,-50%)',
              background: 'white', borderRadius: 24, padding: 32, maxWidth: 380, width: 'calc(100% - 32px)',
              boxShadow: '0 24px 60px rgba(0,0,0,0.18)', pointerEvents: 'auto', zIndex: 201
            }}>
              <div style={{ width: 48, height: 48, borderRadius: 16, background: 'rgba(198,160,246,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 16 }}>
                <span style={{ fontSize: 24 }}>👋</span>
              </div>
              <p style={{ fontSize: 11, fontWeight: 700, color: C.accent, letterSpacing: '.08em', textTransform: 'uppercase', marginBottom: 8 }}>1 of 3</p>
              <h3 style={{ fontSize: 20, fontWeight: 900, color: C.txt, marginBottom: 10 }}>Your meal plan is ready</h3>
              <p style={{ fontSize: 14, color: C.muted, lineHeight: 1.6, marginBottom: 24 }}>
                Head to <strong>Meal Planner</strong> to see today's meals. Tap any day in the strip to browse the full week.
              </p>
              <div style={{ display: 'flex', gap: 10 }}>
                <button onClick={finishOnboarding} style={{ flex: 1, padding: '11px 0', borderRadius: 12, border: `1px solid ${C.cardBdr}`, background: 'white', color: C.muted, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: "'Plus Jakarta Sans',sans-serif" }}>
                  Skip
                </button>
                <button onClick={nextOnboardingStep} style={{ flex: 2, padding: '11px 0', borderRadius: 12, border: 'none', background: C.accent, color: 'white', fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: "'Plus Jakarta Sans',sans-serif" }}>
                  Got it →
                </button>
              </div>
            </div>
          )}

          {onboardingStep === 1 && (
            <div style={{
              position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%,-50%)',
              background: 'white', borderRadius: 24, padding: 32, maxWidth: 380, width: 'calc(100% - 32px)',
              boxShadow: '0 24px 60px rgba(0,0,0,0.18)', pointerEvents: 'auto', zIndex: 201
            }}>
              <div style={{ width: 48, height: 48, borderRadius: 16, background: 'rgba(198,160,246,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 16 }}>
                <span style={{ fontSize: 24 }}>📋</span>
              </div>
              <p style={{ fontSize: 11, fontWeight: 700, color: C.accent, letterSpacing: '.08em', textTransform: 'uppercase', marginBottom: 8 }}>2 of 3</p>
              <h3 style={{ fontSize: 20, fontWeight: 900, color: C.txt, marginBottom: 10 }}>Generate as many plans as you want</h3>
              <p style={{ fontSize: 14, color: C.muted, lineHeight: 1.6, marginBottom: 24 }}>
                Every plan you generate gets saved under <strong>Saved Plans</strong>. Switch between them anytime, great for planning different weeks or trying a new diet.
              </p>
              <div style={{ display: 'flex', gap: 10 }}>
                <button onClick={finishOnboarding} style={{ flex: 1, padding: '11px 0', borderRadius: 12, border: `1px solid ${C.cardBdr}`, background: 'white', color: C.muted, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: "'Plus Jakarta Sans',sans-serif" }}>
                  Skip
                </button>
                <button onClick={nextOnboardingStep} style={{ flex: 2, padding: '11px 0', borderRadius: 12, border: 'none', background: C.accent, color: 'white', fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: "'Plus Jakarta Sans',sans-serif" }}>
                  Got it →
                </button>
              </div>
            </div>
          )}

          {onboardingStep === 2 && (
            <div style={{
              position: 'absolute', top: 70, right: 16,
              background: 'white', borderRadius: 20, padding: 24, maxWidth: 300, width: 'calc(100% - 32px)',
              boxShadow: '0 24px 60px rgba(0,0,0,0.18)', pointerEvents: 'auto', zIndex: 201
            }}>
              <div style={{ position: 'absolute', top: -8, right: 28, width: 16, height: 16, background: 'white', transform: 'rotate(45deg)', borderLeft: `1px solid ${C.cardBdr}`, borderTop: `1px solid ${C.cardBdr}` }} />
              <p style={{ fontSize: 11, fontWeight: 700, color: C.accent, letterSpacing: '.08em', textTransform: 'uppercase', marginBottom: 8 }}>3 of 3</p>
              <h3 style={{ fontSize: 17, fontWeight: 900, color: C.txt, marginBottom: 8 }}>Keep an eye on this bell 🔔</h3>
              <p style={{ fontSize: 13, color: C.muted, lineHeight: 1.6, marginBottom: 20 }}>
                It tells you when your plan is ending, tracks your generation limit, and shows today's calorie summary.
              </p>
              <button onClick={finishOnboarding} style={{ width: '100%', padding: '11px 0', borderRadius: 12, border: 'none', background: C.accent, color: 'white', fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: "'Plus Jakarta Sans',sans-serif" }}>
                Let's go 🎉
              </button>
            </div>
          )}
        </div>
      )}
    </>
  )
}