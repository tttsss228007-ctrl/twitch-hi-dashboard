import type { HTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn, type Tone } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-5 whitespace-nowrap [&_svg]:size-3',
  {
    variants: {
      tone: {
        neutral: 'border-white/10 bg-white/5 text-foreground/90',
        violet: 'border-violet-400/30 bg-violet-500/15 text-violet-200',
        success: 'border-emerald-400/30 bg-emerald-500/12 text-emerald-300',
        error: 'border-red-400/30 bg-red-500/12 text-red-300',
        warning: 'border-amber-400/30 bg-amber-500/12 text-amber-300',
        info: 'border-sky-400/30 bg-sky-500/12 text-sky-300',
        muted: 'border-white/10 bg-white/[0.03] text-muted-foreground',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone: tone as Tone | null | undefined }), className)} {...props} />;
}
