'use client'

import {
  Car, Clapperboard, Fuel, Mail, Pill, Plane, Plug, Receipt, ShoppingBag, ShoppingBasket,
  TrainFront, TrendingUp, UtensilsCrossed, type LucideIcon,
} from 'lucide-react'

/** The email connector, always first. The others come from the server, one per category. */
export const GMAIL_SECTION = { id: 'gmail', label: 'Email', icon: 'mail' } as const

/** Holdings sources (a CAS, later brokers) that keep Net Worth up to date. Listed after Email. */
export const INVESTMENTS_SECTION = { id: 'investments', label: 'Investments', icon: 'trending-up' } as const

/**
 * The icons a section can name. Listed one by one on purpose: looking any icon up by name
 * (`lucide-react/dynamic`) makes the dev server compile every lucide icon on every page.
 */
const ICONS: Record<string, LucideIcon> = {
  car: Car,
  clapperboard: Clapperboard,
  fuel: Fuel,
  mail: Mail,
  pill: Pill,
  plane: Plane,
  receipt: Receipt,
  'shopping-bag': ShoppingBag,
  'shopping-basket': ShoppingBasket,
  'train-front': TrainFront,
  'trending-up': TrendingUp,
  'utensils-crossed': UtensilsCrossed,
}

/** A section's icon. A name that is not listed above shows a plug. */
export function ConnectorIcon({ name, size = 14, className }: { name: string; size?: number; className?: string }) {
  const Icon = ICONS[name] ?? Plug
  return <Icon size={size} className={className} />
}
