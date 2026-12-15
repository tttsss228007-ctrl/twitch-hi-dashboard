import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4 select-none active:scale-[0.98]',
  {
    variants: {
      variant: {
        default: 'bg-gradient-to-b from-violet-500 to-violet-600 text-white shadow-[0_8px_24px_-10px_rgba(124,58,237,0.9)] hover:from-violet-400 hover:to-violet-500',
        secondary: 'bg-secondary text-secondary-foreground border border-border hover:bg-accent',
        outline: 'border border-input bg-transparent text-foreground hover:bg-accent/70 hover:border-violet-400/40',
        ghost: 'text-muted-foreground hover:text-foreground hover:bg-accent/60',
        destructive: 'bg-red-500/90 text-white hover:bg-red-500 shadow-[0_8px_24px_-12px_rgba(239,68,68,0.8)]',
        success: 'bg-emerald-500/90 text-white hover:bg-emerald-500',
        warning: 'bg-amber-500 text-amber-950 hover:bg-amber-400 font-semibold',
        link: 'text-violet-300 underline-offset-4 hover:underline hover:text-violet-200',
      },
      size: {
        default: 'h-9 px-4 py-2',
        sm: 'h-8 rounded-md px-3 text-xs',
        lg: 'h-11 rounded-xl px-6 text-base',
        icon: 'h-9 w-9',
        'icon-sm': 'h-8 w-8 rounded-md',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild = false, loading = false, disabled, children, ...props },
  ref,
) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp ref={ref} className={cn(buttonVariants({ variant, size }), className)} disabled={disabled || loading} {...props}>
      {loading ? (
        <>
          <Loader2 className="size-4 animate-spin" aria-hidden />
          {asChild ? null : children}
        </>
      ) : (
        children
      )}
    </Comp>
  );
});
