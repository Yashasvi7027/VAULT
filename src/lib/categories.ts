import {
  Briefcase,
  FolderKey,
  Landmark,
  Mail,
  ShoppingBag,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { CredentialCategory } from '../types/vault';

export interface CategoryMeta {
  id: CredentialCategory;
  label: string;
  description: string;
  icon: LucideIcon;
  badgeBg: string;
  badgeText: string;
  cardBorder: string;
}

export const CATEGORY_META: Record<CredentialCategory, CategoryMeta> = {
  'Social Media': {
    id: 'Social Media',
    label: 'Social Media',
    description: 'Facebook, Instagram, WhatsApp, and community sites',
    icon: Users,
    badgeBg: 'bg-blue-50',
    badgeText: 'text-blue-800',
    cardBorder: 'border-blue-200 hover:border-blue-400',
  },
  Banking: {
    id: 'Banking',
    label: 'Banking',
    description: 'Banks, credit cards, pension, and payment apps',
    icon: Landmark,
    badgeBg: 'bg-emerald-50',
    badgeText: 'text-emerald-800',
    cardBorder: 'border-emerald-200 hover:border-emerald-400',
  },
  Email: {
    id: 'Email',
    label: 'Email',
    description: 'Gmail, Outlook, Yahoo, and personal mail accounts',
    icon: Mail,
    badgeBg: 'bg-indigo-50',
    badgeText: 'text-indigo-800',
    cardBorder: 'border-indigo-200 hover:border-indigo-400',
  },
  Shopping: {
    id: 'Shopping',
    label: 'Shopping',
    description: 'Amazon, grocery delivery, and online stores',
    icon: ShoppingBag,
    badgeBg: 'bg-amber-50',
    badgeText: 'text-amber-900',
    cardBorder: 'border-amber-200 hover:border-amber-400',
  },
  Work: {
    id: 'Work',
    label: 'Work',
    description: 'Office tools, payroll portals, and work accounts',
    icon: Briefcase,
    badgeBg: 'bg-slate-100',
    badgeText: 'text-slate-800',
    cardBorder: 'border-slate-300 hover:border-slate-500',
  },
  Personal: {
    id: 'Personal',
    label: 'Personal',
    description: 'Healthcare portals, utilities, and home services',
    icon: User,
    badgeBg: 'bg-teal-50',
    badgeText: 'text-teal-800',
    cardBorder: 'border-teal-200 hover:border-teal-400',
  },
  Other: {
    id: 'Other',
    label: 'Other',
    description: 'Any other websites, clubs, or memberships',
    icon: FolderKey,
    badgeBg: 'bg-gray-100',
    badgeText: 'text-gray-800',
    cardBorder: 'border-gray-300 hover:border-gray-500',
  },
};

export const CATEGORY_LIST: CategoryMeta[] = Object.values(CATEGORY_META);
