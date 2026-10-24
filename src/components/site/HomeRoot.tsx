import { useEffect, useState } from 'react';
import { ExperienceRoot } from '../ExperienceRoot';
import { SiteContent } from './SiteContent';
import { MobileHomepage } from './MobileHomepage';
import { getSyncTier } from '../../lib/DeviceTier';

export function HomeRoot() {
  const [isMobileDevice, setIsMobileDevice] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const syncTier = getSyncTier();
    const isSmallScreen = window.innerWidth < 768;
    return Boolean(syncTier || isSmallScreen);
  });

  useEffect(() => {
    const checkMobile = () => {
      const syncTier = getSyncTier();
      const isSmallScreen = window.innerWidth < 768;
      setIsMobileDevice(Boolean(syncTier || isSmallScreen));
    };
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  if (isMobileDevice) {
    return <MobileHomepage />;
  }

  return (
    <>
      <ExperienceRoot />
      <SiteContent />
    </>
  );
}
