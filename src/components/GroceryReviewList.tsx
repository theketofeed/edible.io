import { Check, X } from 'lucide-react'

interface GroceryReviewListProps {
  items: string[]
  onRemoveItem: (index: number) => void
  className?: string
}

export default function GroceryReviewList({ items, onRemoveItem, className = '' }: GroceryReviewListProps) {
  if (items.length === 0) return null

  return (
    <div className={`min-w-0 max-w-full border-t border-gray-200/70 pt-4 ${className}`}>
      <div className="flex items-center gap-2 mb-3">
        <Check className="w-4 h-4 text-emerald-600" aria-hidden="true" />
        <p className="text-sm font-bold text-gray-900">
          {items.length} grocery {items.length === 1 ? 'item' : 'items'} ready
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {items.map((item, index) => (
          <span
            key={`${item}-${index}`}
            className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-gray-200 bg-gray-50 py-1 pl-2.5 pr-1.5 text-xs font-medium text-gray-800"
          >
            <span className="min-w-0 break-words">{item}</span>
            <button
              type="button"
              onClick={() => onRemoveItem(index)}
              aria-label={`Remove ${item}`}
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-gray-200 hover:text-red-500"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>
    </div>
  )
}
