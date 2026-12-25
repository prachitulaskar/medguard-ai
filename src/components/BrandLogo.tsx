import { useState } from 'react';
import { Shield } from 'lucide-react';

export const MEDGUARD_LOGO_SRC = '/assets/aistudio/MedGuard_AI_logo__transparent__768f1485.png';

interface BrandLogoProps {
  /** 'header' displays the cropped shield emblem beside a crisp wordmark; 'stacked' displays the full uncropped lockup. */
  variant?: 'header' | 'stacked';
  /** Controls sizing of the header emblem or stacked lockup. */
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function BrandLogo({ variant = 'header', size = 'md', className = '' }: BrandLogoProps) {
  const [failed, setFailed] = useState(false);

  if (variant === 'stacked') {
    const dim = size === 'lg' ? 'h-40 w-40' : size === 'sm' ? 'h-24 w-24' : 'h-32 w-32';
    return (
      <div className={`inline-flex items-center justify-center ${className}`}>
        {!failed ? (
          <img
            src={MEDGUARD_LOGO_SRC}
            alt="MedGuard AI"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className={`${dim} object-contain mix-blend-multiply select-none`}
          />
        ) : (
          <div className="flex flex-col items-center gap-2 text-[#0B2545]">
            <Shield className="h-10 w-10 text-[#0A8F8A]" />
            <span className="font-display text-xl font-bold tracking-tight">
              MEDGUARD <span className="text-[#0A8F8A]">AI</span>
            </span>
          </div>
        )}
      </div>
    );
  }

  const iconBox =
    size === 'lg' ? 'h-10 w-10' : size === 'sm' ? 'h-7 w-7' : 'h-8 w-8';
  const textSize =
    size === 'lg' ? 'text-[20px]' : size === 'sm' ? 'text-[16px]' : 'text-[18px]';

  return (
    <span className={`inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${className}`}>
      {!failed ? (
        <span className={`relative inline-block shrink-0 overflow-hidden ${iconBox}`}>
          <img
            src={MEDGUARD_LOGO_SRC}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="pointer-events-none absolute top-[-46.33%] left-[-68.94%] h-[238%] w-[238%] max-w-none mix-blend-multiply select-none"
          />
        </span>
      ) : (
        <Shield className={`${iconBox} shrink-0 text-[#0B2545]`} aria-hidden="true" />
      )}
      <span
        className={`font-display ${textSize} font-bold tracking-[0.02em] text-[#0B2545] leading-none`}
      >
        MEDGUARD <span className="text-[#0A8F8A]">AI</span>
      </span>
    </span>
  );
}
