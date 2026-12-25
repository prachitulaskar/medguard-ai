import { useRef, useState } from 'react';
import { ArrowRight, Shield } from 'lucide-react';
import { MEDGUARD_LOGO_SRC } from './BrandLogo';

interface WelcomeSplashViewProps {
  isReturningVisitor: boolean;
  onGetStarted: () => void;
  onLogIn: () => void;
}

export function WelcomeSplashView({
  isReturningVisitor,
  onGetStarted,
  onLogIn,
}: WelcomeSplashViewProps) {
  const [logoFailed, setLogoFailed] = useState(false);
  const [exiting, setExiting] = useState(false);
  const exitedRef = useRef(false);

  const transitionTo = (callback: () => void) => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    setExiting(true);
    window.setTimeout(() => {
      callback();
    }, 220);
  };

  const heading = isReturningVisitor ? 'Welcome Back!' : 'Welcome to MedGuard AI';
  const subtitle = isReturningVisitor
    ? "We're glad to see you again. Your medicine safety journey continues here."
    : 'Your Health. Your Medicines. Our Intelligence.';

  return (
    <div
      className={`relative flex min-h-[100dvh] w-full flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-[#0B2F63] via-[#1353A5] to-[#0A7F8A] px-6 py-12 text-white transition-opacity duration-200 ${
        exiting ? 'opacity-0' : 'opacity-100'
      }`}
    >
      {/* Subtle concentric abstract medical & AI pattern rings */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="absolute -right-28 -top-28 h-[420px] w-[420px] rounded-full border-[56px] border-white/[0.055]" />
        <div className="absolute -bottom-36 -left-32 h-[480px] w-[480px] rounded-full border-[68px] border-white/[0.055]" />
        <div className="absolute left-1/2 top-1/2 h-[340px] w-[340px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/[0.06] blur-2xl sm:h-[460px] sm:w-[460px]" />

        <svg
          viewBox="0 0 800 600"
          fill="none"
          className="absolute inset-0 h-full w-full opacity-[0.14]"
          preserveAspectRatio="xMidYMid slice"
        >
          <path
            d="M80 140 H200 L250 190 H320 M720 460 H590 L540 410 H470 M110 470 H210 L260 420 M690 130 H580 L530 180"
            stroke="white"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="200" cy="140" r="4" fill="#5EEAD4" />
          <circle cx="320" cy="190" r="3.5" fill="white" />
          <circle cx="590" cy="460" r="4" fill="#5EEAD4" />
          <circle cx="470" cy="410" r="3.5" fill="white" />
          <circle cx="260" cy="420" r="4" fill="#5EEAD4" />
          <circle cx="530" cy="180" r="4" fill="#5EEAD4" />
          <path
            d="M660 290 h24 m-12 -12 v24 M130 290 h24 m-12 -12 v24"
            stroke="white"
            strokeWidth="2"
            strokeLinecap="round"
            opacity="0.65"
          />
        </svg>
      </div>

      {/* Centered MedGuard AI welcome content */}
      <div className="relative z-10 flex w-full max-w-[460px] flex-col items-center text-center animate-auth-enter">
        <div className="flex h-24 w-24 items-center justify-center rounded-[28px] bg-white shadow-[0_20px_50px_-14px_rgba(4,18,43,0.45)] sm:h-28 sm:w-28">
          {!logoFailed ? (
            <span className="relative inline-block h-[66px] w-[66px] overflow-hidden sm:h-[78px] sm:w-[78px]">
              <img
                src={MEDGUARD_LOGO_SRC}
                alt="MedGuard AI"
                referrerPolicy="no-referrer"
                onError={() => setLogoFailed(true)}
                className="pointer-events-none absolute top-[-46.33%] left-[-68.94%] h-[238%] w-[238%] max-w-none select-none"
              />
            </span>
          ) : (
            <Shield className="h-12 w-12 text-[#0B2545]" aria-hidden="true" />
          )}
        </div>

        <p className="mt-6 font-display text-sm font-bold tracking-[0.14em] text-[#99F6E4]">
          MEDGUARD AI
        </p>

        <h1
          className="mt-3 font-display text-[30px] font-bold leading-[1.15] tracking-tight text-white sm:text-[38px]"
          style={{ textWrap: 'balance' }}
        >
          {heading}
        </h1>

        <p
          className="mt-3 max-w-[38ch] text-[15px] font-medium leading-relaxed text-[#E0EEFF] sm:text-base"
          style={{ textWrap: 'balance' }}
        >
          {subtitle}
        </p>

        <div className="mt-9 flex w-full max-w-[320px] flex-col items-center gap-4">
          {isReturningVisitor ? (
            <>
              <button
                type="button"
                onClick={() => transitionTo(onLogIn)}
                className="inline-flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-white px-6 text-sm font-semibold text-[#0B2545] shadow-[0_14px_30px_-10px_rgba(4,18,43,0.45)] transition-all hover:bg-[#F1F7FF] active:scale-[0.99] cursor-pointer"
              >
                <span>Log In</span>
                <ArrowRight className="h-4 w-4 text-[#1652B8]" />
              </button>
              <button
                type="button"
                onClick={() => transitionTo(onGetStarted)}
                className="text-sm font-semibold text-[#E0EEFF] underline-offset-4 transition-colors hover:text-white hover:underline cursor-pointer"
              >
                Create an Account
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => transitionTo(onGetStarted)}
                className="inline-flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-white px-6 text-sm font-semibold text-[#0B2545] shadow-[0_14px_30px_-10px_rgba(4,18,43,0.45)] transition-all hover:bg-[#F1F7FF] active:scale-[0.99] cursor-pointer"
              >
                <span>Get Started</span>
                <ArrowRight className="h-4 w-4 text-[#1652B8]" />
              </button>
              <p className="text-sm text-[#D8E9FF]">
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => transitionTo(onLogIn)}
                  className="font-semibold text-white underline underline-offset-4 transition-opacity hover:opacity-90 cursor-pointer"
                >
                  Log In
                </button>
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
