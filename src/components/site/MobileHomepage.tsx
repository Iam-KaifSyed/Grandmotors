import { useState, useEffect } from 'react';
import { SERVICES } from './servicesData';
import { ThemeModeToggle, MobileThemeControls } from '../ui/ThemeControls';
import { DeveloperWatermark } from './DeveloperWatermark';
import {
  ArrowRightIcon,
  PhoneIcon,
  WhatsAppIcon,
  PinIcon,
  CheckIcon,
} from './Icons';

const PHONE_TEL = '+918623948898';
const PHONE_DISPLAY = '+91 86239 48898';
const WHATSAPP_URL = 'https://wa.me/918623948898';
const MAPS_LINK = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
  'Grand Motors, Metro Pillar No. 842, 5-7-73/NR, beside JSP Honda Showroom, Habeeb Nagar, Moosapet, Hyderabad, Telangana 500072'
)}`;

const NAV_LINKS = [
  { href: '/', label: 'Home' },
  { href: '/services', label: 'Services' },
  { href: '/gallery', label: 'Gallery' },
  { href: '/book-service?location=doorstep#doorstep', label: 'Doorstep Service', badge: 'NEW' },
  { href: '/my-bookings', label: 'My Bookings' },
  { href: '/track-booking', label: 'Track Booking' },
  { href: '/about', label: 'About' },
  { href: '/contact', label: 'Contact' },
];

const REVIEWS = [
  {
    name: 'Rajesh K.',
    location: 'Madhapur',
    car: 'Mercedes-Benz C-Class',
    rating: 5,
    text: 'Brought my car for brake and diagnostic service. Extremely professional team, transparent quote before starting, and delivered right on time.',
  },
  {
    name: 'Vikram S.',
    location: 'Gachibowli',
    car: 'BMW 3 Series',
    rating: 5,
    text: 'Had a flat battery emergency near Shamshabad at midnight. Grand Motors dispatched their mobile unit within 35 minutes and replaced the battery on the spot. Lifesaver!',
  },
  {
    name: 'Priya M.',
    location: 'Jubilee Hills',
    car: 'Audi A4',
    rating: 5,
    text: 'Best workshop experience in Hyderabad. They use genuine parts and their computerised diagnostics found an intermittent electrical fault other mechanics missed.',
  },
];

const WORKSHOP_HIGHLIGHTS = [
  {
    title: 'Specialist Service Bays',
    desc: '8 fully equipped bays with pneumatic lifts, precision alignment racks and dealer-grade tooling.',
    image: 'https://images.unsplash.com/photo-1486262715619-67b85e0b08d3?auto=format&fit=crop&w=1200&q=80',
  },
  {
    title: 'Computerised Diagnostics',
    desc: 'Full-system module scanning and fault isolation for engine, transmission, ABS and hybrid electronics.',
    image: 'https://images.unsplash.com/photo-1581092160607-ee22621dd758?auto=format&fit=crop&w=1200&q=80',
  },
  {
    title: 'Doorstep Support Vans',
    desc: 'Equipped mobile units bringing battery jump starts, tire care and minor repairs to your home or office.',
    image: 'https://images.unsplash.com/photo-1619642751034-765dfdf7c58e?auto=format&fit=crop&w=1200&q=80',
  },
];

const ROTATING_WORDS = ['POWER.', 'PERFORMANCE.', 'PASSION.', 'EXCELLENCE.'];

function RotatingHeroWord() {
  const [wordIndex, setWordIndex] = useState(0);
  const [isReducedMotion, setIsReducedMotion] = useState(false);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    setIsReducedMotion(mediaQuery.matches);

    const handleMediaChange = (e: MediaQueryListEvent) => {
      setIsReducedMotion(e.matches);
    };
    mediaQuery.addEventListener('change', handleMediaChange);

    if (mediaQuery.matches) return;

    let intervalId: NodeJS.Timeout | null = null;

    const startInterval = () => {
      if (intervalId) clearInterval(intervalId);
      intervalId = setInterval(() => {
        if (!document.hidden) {
          setWordIndex((prev) => (prev + 1) % ROTATING_WORDS.length);
        }
      }, 2800);
    };

    startInterval();

    const handleVisibility = () => {
      if (document.hidden) {
        if (intervalId) clearInterval(intervalId);
      } else {
        startInterval();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      if (intervalId) clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      mediaQuery.removeEventListener('change', handleMediaChange);
    };
  }, []);

  if (isReducedMotion) {
    return <span className="text-[var(--gm-accent-primary)]">POWER.</span>;
  }

  return (
    <span className="inline-block relative overflow-hidden h-[1.1em] align-top">
      <span className="invisible select-none block" aria-hidden="true">
        PERFORMANCE.
      </span>
      {ROTATING_WORDS.map((word, idx) => (
        <span
          key={word}
          className={`absolute inset-0 text-[var(--gm-accent-primary)] transition-all duration-500 ease-out ${
            idx === wordIndex
              ? 'opacity-100 translate-y-0'
              : 'opacity-0 translate-y-4 pointer-events-none'
          }`}
        >
          {word}
        </span>
      ))}
    </span>
  );
}

export function MobileHomepage() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Prevent background scrolling while mobile menu is open
  useEffect(() => {
    if (mobileMenuOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [mobileMenuOpen]);

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && mobileMenuOpen) {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen]);

  return (
    <div className="min-h-screen bg-[var(--gm-bg-page)] text-[var(--gm-text-primary)] transition-colors duration-200">
      {/* Mobile Header / Navbar */}
      <header className="sticky top-0 z-50 flex items-center justify-between px-3 sm:px-4 py-3 bg-[var(--gm-bg-surface)]/95 backdrop-blur-md border-b border-[var(--gm-border-subtle)]">
        <a href="/" className="flex items-center gap-1.5 sm:gap-2 cursor-pointer">
          <span className="text-[11px] sm:text-sm font-extrabold tracking-[0.18em] text-[var(--gm-text-primary)] uppercase truncate max-w-[130px] sm:max-w-none">
            Grand Motors
          </span>
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--gm-accent-primary)] shadow-[0_0_6px_var(--gm-accent-glow)] shrink-0" />
        </a>

        {/* Top-right action controls: Theme Toggle, Phone, Book, Hamburger */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <ThemeModeToggle />
          <a
            href={`tel:${PHONE_TEL}`}
            className="grid place-items-center w-8 h-8 sm:w-9 sm:h-9 rounded-full border border-[var(--gm-border-medium)] bg-[var(--gm-bg-card)] text-[var(--gm-accent-primary)] hover:border-[var(--gm-accent-border)] transition-colors"
            aria-label="Call workshop"
          >
            <PhoneIcon className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </a>
          <a
            href="/book-service"
            className="inline-flex items-center justify-center px-3 sm:px-4 py-1.5 sm:py-2 rounded-full bg-[var(--gm-accent-primary)] text-[var(--gm-accent-foreground)] text-[10px] sm:text-[11px] font-semibold tracking-wider uppercase shadow-md hover:bg-[var(--gm-accent-hover)] transition-colors"
          >
            Book
          </a>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            aria-label="Toggle navigation menu"
            aria-expanded={mobileMenuOpen}
            className="grid place-items-center w-8 h-8 sm:w-9 sm:h-9 rounded-full border border-[var(--gm-border-medium)] bg-[var(--gm-bg-card)] text-[var(--gm-text-primary)] hover:text-[var(--gm-accent-primary)] hover:border-[var(--gm-accent-border)] transition-all cursor-pointer"
          >
            {mobileMenuOpen ? (
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
              </svg>
            ) : (
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            )}
          </button>
        </div>
      </header>

      {/* Mobile Navigation Drawer Overlay */}
      {mobileMenuOpen && (
        <div className="fixed inset-x-3 top-[52px] z-50 animate-in fade-in duration-200">
          <div className="bg-[var(--gm-bg-modal)]/95 backdrop-blur-xl border border-[var(--gm-border-medium)] rounded-2xl p-4 shadow-2xl space-y-3 max-w-sm mx-auto max-h-[calc(100dvh-64px)] overflow-y-auto transform scale-[0.95] origin-top">
            <div className="flex items-center justify-between pb-1.5 border-b border-[var(--gm-border-subtle)] md:hidden">
              <span className="text-[10px] font-semibold tracking-[0.2em] uppercase text-[var(--gm-text-muted)]">
                Navigation
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="grid place-items-center w-6 h-6 rounded-full bg-[var(--gm-bg-card)] border border-[var(--gm-border-subtle)] text-[var(--gm-text-primary)] hover:text-[var(--gm-accent-primary)] transition-colors text-xs"
                aria-label="Close menu"
              >
                ✕
              </button>
            </div>

            <nav className="flex flex-col gap-0.5">
              {NAV_LINKS.map((link) => (
                <a
                  key={link.label}
                  href={link.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center justify-between px-3.5 py-1.5 text-[11px] font-bold tracking-[0.14em] uppercase text-[var(--gm-text-secondary)] hover:text-[var(--gm-text-primary)] hover:bg-[var(--gm-bg-card-hover)] rounded-xl transition-all"
                >
                  <div className="flex items-center gap-2">
                    <span>{link.label}</span>
                    {link.badge && (
                      <span className="inline-flex items-center px-1.5 py-0.5 text-[8.5px] font-extrabold tracking-wider uppercase rounded-full bg-[var(--gm-accent-muted)] text-[var(--gm-accent-primary)] border border-[var(--gm-accent-border)] animate-accent-glow shadow-[0_0_8px_var(--gm-accent-glow)]">
                        {link.badge}
                      </span>
                    )}
                  </div>
                  <span className="text-[var(--gm-accent-primary)] text-xs">&rarr;</span>
                </a>
              ))}
            </nav>

            {/* Mobile Theme Controls inside the drawer */}
            <MobileThemeControls />

            <div className="pt-2 border-t border-[var(--gm-border-subtle)] space-y-2">
              <a
                href="/book-service"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-center w-full px-4 py-2.5 text-[11px] font-bold tracking-[0.18em] uppercase text-[var(--gm-accent-foreground)] bg-[var(--gm-accent-primary)] hover:bg-[var(--gm-accent-hover)] rounded-xl transition-colors text-center shadow-lg shadow-[var(--gm-accent-primary)]/20"
              >
                Book Service
              </a>
              <div className="grid grid-cols-2 gap-2 pt-0.5">
                <a
                  href={`tel:${PHONE_TEL}`}
                  className="flex items-center justify-center gap-1.5 px-3 py-1.5 text-[10.5px] font-semibold tracking-wider uppercase text-[var(--gm-text-primary)] bg-[var(--gm-bg-card)] hover:bg-[var(--gm-bg-card-hover)] border border-[var(--gm-border-subtle)] rounded-xl transition-colors"
                >
                  <PhoneIcon className="w-3.5 h-3.5 text-[var(--gm-accent-primary)]" />
                  <span>Call</span>
                </a>
                <a
                  href={WHATSAPP_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-1.5 px-3 py-1.5 text-[10.5px] font-semibold tracking-wider uppercase text-[#25D366] bg-[#25D366]/10 hover:bg-[#25D366]/20 border border-[#25D366]/20 rounded-xl transition-colors"
                >
                  <WhatsAppIcon className="w-3.5 h-3.5" />
                  <span>WhatsApp</span>
                </a>
              </div>
            </div>

            <div className="pt-2.5 border-t border-[var(--gm-border-subtle)] flex justify-center">
              <DeveloperWatermark />
            </div>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* 1. HERO SECTION                                              */}
      {/* ============================================================ */}
      <section className="relative isolate overflow-hidden px-4 pt-8 pb-14 sm:pt-12 sm:pb-20 border-b border-[var(--gm-border-subtle)] bg-[var(--gm-bg-surface)]">
        <div aria-hidden="true" className="absolute inset-0 -z-10">
          <img
            src="https://images.unsplash.com/photo-1617814076367-b759c7d7e738?auto=format&fit=crop&w=1200&q=80"
            alt="Mercedes-AMG performance luxury car in workshop"
            className="w-full h-full object-cover object-center opacity-35"
            loading="eager"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[var(--gm-bg-page)] via-[var(--gm-bg-surface)]/80 to-[var(--gm-bg-page)]" />
        </div>

        <div className="max-w-xl mx-auto text-center space-y-4 animate-fade-in">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[var(--gm-accent-muted)] border border-[var(--gm-accent-border)] text-[var(--gm-accent-primary)] text-[10px] font-semibold tracking-[0.25em] uppercase">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--gm-accent-primary)] animate-pulse" />
            <span>Hyderabad’s Elite Auto Workshop</span>
          </div>

          <h1 className="text-3xl sm:text-5xl font-black tracking-[-0.035em] text-[var(--gm-text-primary)] leading-[1.02] uppercase">
            Precision.
            <br />
            <RotatingHeroWord />
            <br />
            Perfection.
          </h1>

          <p className="text-xs sm:text-sm leading-relaxed text-[var(--gm-text-secondary)] max-w-md mx-auto">
            Certified automotive mechanics, computerised diagnostics and 24/7 doorstep assistance in Moosapet, Madhapur, Shamshabad & Attapur.
          </p>

          <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5">
            <a
              href="/book-service"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-full bg-[var(--gm-accent-primary)] text-[var(--gm-accent-foreground)] font-semibold text-xs tracking-wider uppercase shadow-lg shadow-[var(--gm-accent-primary)]/20 cursor-pointer"
            >
              Book a Service
              <ArrowRightIcon className="w-4 h-4" />
            </a>
            <a
              href={WHATSAPP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-full border border-[var(--gm-border-medium)] text-[var(--gm-text-primary)] font-semibold text-xs tracking-wider uppercase hover:bg-[var(--gm-accent-muted)] cursor-pointer"
            >
              <WhatsAppIcon className="w-4 h-4 text-[#25D366]" />
              WhatsApp Us
            </a>
          </div>

          {/* Quick trust badges */}
          <div className="grid grid-cols-3 gap-2 pt-6 border-t border-[var(--gm-border-subtle)] mt-6 text-center">
            <div className="p-2 rounded-xl bg-[var(--gm-bg-card)] border border-[var(--gm-border-subtle)]">
              <p className="text-lg font-bold text-[var(--gm-text-primary)]">4.9★</p>
              <p className="text-[10px] text-[var(--gm-text-muted)] uppercase tracking-wider">Rating</p>
            </div>
            <div className="p-2 rounded-xl bg-[var(--gm-bg-card)] border border-[var(--gm-border-subtle)]">
              <p className="text-lg font-bold text-[var(--gm-text-primary)]">20k+</p>
              <p className="text-[10px] text-[var(--gm-text-muted)] uppercase tracking-wider">Serviced</p>
            </div>
            <div className="p-2 rounded-xl bg-[var(--gm-bg-card)] border border-[var(--gm-border-subtle)]">
              <p className="text-lg font-bold text-[var(--gm-text-primary)]">24/7</p>
              <p className="text-[10px] text-[var(--gm-text-muted)] uppercase tracking-wider">Roadside</p>
            </div>
          </div>
        </div>
      </section>

      {/* ============================================================ */}
      {/* 2. SIGNATURE SERVICES (Image-led cards)                      */}
      {/* ============================================================ */}
      <section className="px-4 py-12 bg-[var(--gm-bg-page)]">
        <div className="max-w-xl mx-auto">
          <div className="text-center mb-8">
            <span className="text-[10px] font-semibold tracking-[0.3em] text-[var(--gm-accent-primary)] uppercase">
              The Catalogue
            </span>
            <h2 className="mt-1 text-2xl font-extrabold uppercase tracking-tight text-[var(--gm-text-primary)]">
              Signature Services
            </h2>
            <p className="mt-1.5 text-xs text-[var(--gm-text-secondary)]">
              Specialist care for every automotive system under one roof.
            </p>
          </div>

          <div className="grid gap-5">
            {SERVICES.slice(0, 6).map((service) => (
              <article
                key={service.id}
                className="group overflow-hidden rounded-2xl border border-[var(--gm-border-subtle)] bg-[var(--gm-bg-card)] shadow-sm transition-all hover:border-[var(--gm-accent-border)]"
              >
                <div className="relative aspect-[16/9] overflow-hidden">
                  <img
                    src={service.image}
                    alt={service.imageAlt}
                    loading="lazy"
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[var(--gm-bg-card)] via-transparent to-transparent" />
                </div>
                <div className="p-5 space-y-3">
                  <h3 className="text-base font-bold text-[var(--gm-text-primary)]">
                    {service.title}
                  </h3>
                  <p className="text-xs leading-relaxed text-[var(--gm-text-secondary)]">
                    {service.summary}
                  </p>
                  <ul className="space-y-1.5 pt-2 border-t border-[var(--gm-border-subtle)]">
                    {service.items.slice(0, 3).map((item, idx) => (
                      <li key={idx} className="flex items-center gap-2 text-xs text-[var(--gm-text-secondary)]">
                        <CheckIcon className="w-3.5 h-3.5 text-[var(--gm-accent-primary)] shrink-0" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="pt-2">
                    <a
                      href={`/book-service?service=${encodeURIComponent(service.id)}`}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--gm-accent-primary)] hover:underline"
                    >
                      <span>Book this service</span>
                      <ArrowRightIcon className="w-3.5 h-3.5" />
                    </a>
                  </div>
                </div>
              </article>
            ))}
          </div>

          <div className="mt-8 text-center">
            <a
              href="/services"
              className="inline-flex items-center gap-2 px-6 py-3 rounded-full border border-[var(--gm-border-medium)] text-xs font-semibold uppercase tracking-wider text-[var(--gm-text-primary)] hover:bg-[var(--gm-accent-muted)]"
            >
              <span>View All Services & Pricing</span>
              <ArrowRightIcon className="w-4 h-4" />
            </a>
          </div>
        </div>
      </section>

      {/* ============================================================ */}
      {/* 3. WORKSHOP GALLERY & CRAFTSMANSHIP                          */}
      {/* ============================================================ */}
      <section className="px-4 py-12 bg-[var(--gm-bg-surface)] border-t border-[var(--gm-border-subtle)]">
        <div className="max-w-xl mx-auto space-y-6">
          <div className="text-center">
            <span className="text-[10px] font-semibold tracking-[0.3em] text-[var(--gm-accent-primary)] uppercase">
              Facility & Craftsmanship
            </span>
            <h2 className="mt-1 text-2xl font-extrabold uppercase tracking-tight text-[var(--gm-text-primary)]">
              Inside Our Workshop
            </h2>
            <p className="mt-1.5 text-xs text-[var(--gm-text-secondary)]">
              Equipped with modern lifts, diagnostic gantries and pristine service bays in Moosapet, Hyderabad.
            </p>
          </div>

          <div className="space-y-4">
            {WORKSHOP_HIGHLIGHTS.map((h, i) => (
              <div key={i} className="rounded-2xl overflow-hidden border border-[var(--gm-border-subtle)] bg-[var(--gm-bg-card)]">
                <div className="aspect-[16/9] overflow-hidden">
                  <img src={h.image} alt={h.title} loading="lazy" className="w-full h-full object-cover" />
                </div>
                <div className="p-4 space-y-1">
                  <h3 className="font-bold text-sm text-[var(--gm-text-primary)]">{h.title}</h3>
                  <p className="text-xs text-[var(--gm-text-secondary)] leading-relaxed">{h.desc}</p>
                </div>
              </div>
            ))}
          </div>

          <div className="text-center pt-2">
            <a
              href="/gallery"
              className="inline-flex items-center gap-2 px-6 py-3 rounded-full border border-[var(--gm-border-medium)] text-xs font-semibold uppercase tracking-wider text-[var(--gm-text-primary)] hover:bg-[var(--gm-accent-muted)]"
            >
              <span>Explore Past Work Gallery</span>
              <ArrowRightIcon className="w-4 h-4" />
            </a>
          </div>
        </div>
      </section>

      {/* ============================================================ */}
      {/* 4. GENUINE CUSTOMER REVIEWS & TRUST SIGNALS                  */}
      {/* ============================================================ */}
      <section className="px-4 py-12 bg-[var(--gm-bg-page)] border-t border-[var(--gm-border-subtle)]">
        <div className="max-w-xl mx-auto space-y-6">
          <div className="text-center">
            <span className="text-[10px] font-semibold tracking-[0.3em] text-[var(--gm-accent-primary)] uppercase">
              Verified Feedback
            </span>
            <h2 className="mt-1 text-2xl font-extrabold uppercase tracking-tight text-[var(--gm-text-primary)]">
              Client Reviews
            </h2>
            <p className="mt-1.5 text-xs text-[var(--gm-text-secondary)]">
              Real experiences from car owners across Hyderabad.
            </p>
          </div>

          <div className="grid gap-4">
            {REVIEWS.map((rev, idx) => (
              <div key={idx} className="p-5 rounded-2xl bg-[var(--gm-bg-card)] border border-[var(--gm-border-subtle)] space-y-3 shadow-sm">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-bold text-sm text-[var(--gm-text-primary)]">{rev.name}</h3>
                    <p className="text-[11px] text-[var(--gm-text-muted)]">{rev.car} • {rev.location}</p>
                  </div>
                  <div className="flex text-[var(--gm-accent-primary)] text-xs font-bold">
                    {'★'.repeat(rev.rating)}
                  </div>
                </div>
                <p className="text-xs leading-relaxed text-[var(--gm-text-secondary)]">
                  "{rev.text}"
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ============================================================ */}
      {/* 5. SIMPLE SERVICE BOOKING FORM / WIDGET                      */}
      {/* ============================================================ */}
      <section className="px-4 py-12 bg-[var(--gm-bg-surface)] border-t border-[var(--gm-border-subtle)]">
        <div className="max-w-xl mx-auto p-6 rounded-3xl border border-[var(--gm-accent-border)] bg-[var(--gm-bg-card)] text-center space-y-4 shadow-xl relative overflow-hidden">
          <div aria-hidden="true" className="absolute -right-20 -top-20 w-64 h-64 bg-[var(--gm-accent-primary)]/10 rounded-full blur-2xl pointer-events-none" />

          <span className="text-[10px] font-semibold tracking-[0.3em] text-[var(--gm-accent-primary)] uppercase">
            Instant Booking
          </span>
          <h2 className="text-xl sm:text-2xl font-extrabold text-[var(--gm-text-primary)] uppercase tracking-tight">
            Ready to service your vehicle?
          </h2>
          <p className="text-xs text-[var(--gm-text-secondary)] leading-relaxed">
            Choose your car brand, package and preferred service type (Doorstep or Workshop Bay) in under a minute.
          </p>

          <div className="pt-2">
            <a
              href="/book-service"
              className="w-full inline-flex items-center justify-center gap-2 px-6 py-4 rounded-full bg-[var(--gm-accent-primary)] text-[var(--gm-accent-foreground)] font-semibold text-xs tracking-wider uppercase shadow-lg shadow-[var(--gm-accent-primary)]/20 cursor-pointer"
            >
              Open Booking Flow
              <ArrowRightIcon className="w-4 h-4" />
            </a>
          </div>

          <div className="flex items-center justify-center gap-4 pt-3 text-xs text-[var(--gm-text-muted)]">
            <a href="/track-booking" className="hover:underline">Track Booking ID</a>
            <span>•</span>
            <a href="/my-bookings" className="hover:underline">My Bookings Lookup</a>
          </div>
        </div>
      </section>

      {/* ============================================================ */}
      {/* 6. CONTACT, WHATSAPP, DIRECTIONS & HOURS                     */}
      {/* ============================================================ */}
      <section className="px-4 py-12 bg-[var(--gm-bg-page)] border-t border-[var(--gm-border-subtle)]">
        <div className="max-w-xl mx-auto space-y-6">
          <div className="text-center">
            <span className="text-[10px] font-semibold tracking-[0.3em] text-[var(--gm-accent-primary)] uppercase">
              Location & Hours
            </span>
            <h2 className="mt-1 text-2xl font-extrabold uppercase tracking-tight text-[var(--gm-text-primary)]">
              Visit or Reach Us
            </h2>
          </div>

          <div className="p-5 rounded-2xl bg-[var(--gm-bg-card)] border border-[var(--gm-border-subtle)] space-y-4">
            <div className="flex items-start gap-3">
              <span className="grid place-items-center w-9 h-9 rounded-xl bg-[var(--gm-accent-muted)] text-[var(--gm-accent-primary)] shrink-0">
                <PinIcon className="w-4 h-4" />
              </span>
              <div className="text-xs space-y-1">
                <p className="font-bold text-[var(--gm-text-primary)]">Grand Motors Workshop</p>
                <p className="text-[var(--gm-text-secondary)] leading-relaxed">
                  Metro Pillar No. 842, 5-7-73/NR, Beside JSP Honda Showroom, Habeeb Nagar, Moosapet, Hyderabad, Telangana 500072
                </p>
                <div className="pt-1">
                  <a href={MAPS_LINK} target="_blank" rel="noopener noreferrer" className="text-[var(--gm-accent-primary)] font-semibold hover:underline">
                    Open in Google Maps →
                  </a>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 pt-3 border-t border-[var(--gm-border-subtle)]">
              <span className="grid place-items-center w-9 h-9 rounded-xl bg-[var(--gm-accent-muted)] text-[var(--gm-accent-primary)] shrink-0">
                <PhoneIcon className="w-4 h-4" />
              </span>
              <div className="text-xs space-y-0.5">
                <p className="font-bold text-[var(--gm-text-primary)]">Direct Phone / Hotline</p>
                <a href={`tel:${PHONE_TEL}`} className="text-[var(--gm-accent-primary)] font-semibold hover:underline">
                  {PHONE_DISPLAY}
                </a>
              </div>
            </div>

            <div className="flex items-center gap-3 pt-3 border-t border-[var(--gm-border-subtle)]">
              <span className="grid place-items-center w-9 h-9 rounded-xl bg-[#25D366]/10 text-[#25D366] shrink-0">
                <WhatsAppIcon className="w-4 h-4" />
              </span>
              <div className="text-xs space-y-0.5">
                <p className="font-bold text-[var(--gm-text-primary)]">WhatsApp Support</p>
                <a href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer" className="text-[var(--gm-accent-primary)] font-semibold hover:underline">
                  Chat with Service Advisor →
                </a>
              </div>
            </div>

            <div className="pt-3 border-t border-[var(--gm-border-subtle)] text-xs text-[var(--gm-text-secondary)] space-y-1">
              <p className="font-bold text-[var(--gm-text-primary)]">Working Hours:</p>
              <p>• Workshop Bays: Monday – Sunday, 8:00 AM – 8:00 PM</p>
              <p>• Emergency Roadside & Battery Jump Start: 24/7 Available</p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
