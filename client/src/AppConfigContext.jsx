import { createContext, useContext, useState, useEffect, useCallback } from 'react';

const DEFAULTS = {
  voters: ['Φώτης', 'Μητσέας', 'Παντελής', 'Στέλιας', 'Λεόντιος', 'Κλαίρη'],
  guestVoters: [],
  includeGuests: false,
  groupSize: 6,
  minVoters: 2,
  activeGroup: { id: 1, name: 'The Originals', slug: 'the-originals' },
  allVoters: ['Φώτης', 'Μητσέας', 'Παντελής', 'Στέλιας', 'Λεόντιος', 'Κλαίρη'],
  sandboxMode: false,
  sandboxVoter: '',
  hideHal: false,
  isAdmin: false,
  isSiteAdmin: false,
  isGroupAdmin: false,
  recap: { enabled: false, preset: 'rewind', customLabel: '', year: '2026' },
};

const AppConfigContext = createContext({
  ...DEFAULTS,
  setIncludeGuests: () => {},
  toggleIncludeGuests: () => {},
  refreshConfig: () => Promise.resolve(),
});

export function AppConfigProvider({ children }) {
  const [config, setConfig] = useState(DEFAULTS);
  const [includeGuests, setIncludeGuestsState] = useState(() => {
    try {
      return localStorage.getItem('mn_include_guests') === 'true';
    } catch {
      return false;
    }
  });

  const currentVoter = typeof window !== 'undefined' ? sessionStorage.getItem('voter') : null;
  const isGuestUser = Boolean(
    config.guestVoters?.includes(currentVoter) ||
    config.activeGroup?.members?.some(m => (m.displayName === currentVoter || m.username === currentVoter) && m.role === 'guest')
  );
  const isSiteAdminUser = Boolean(
    config.isSiteAdmin ||
    config.isAdmin ||
    sessionStorage.getItem('isAdmin') === 'true' ||
    currentVoter === 'mnAdmin'
  );
  const isGroupAdminUser = Boolean(
    config.isGroupAdmin ||
    config.activeGroup?.members?.some(m => (m.displayName === currentVoter || m.username === currentVoter) && m.role === 'admin')
  );
  const canToggleGuests = !isGuestUser && (isSiteAdminUser || isGroupAdminUser);

  const setIncludeGuests = useCallback(async (val) => {
    if (!canToggleGuests) return;
    const next = typeof val === 'function' ? val(includeGuests) : Boolean(val);
    try {
      const res = await fetch('/api/config/toggle-guests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includeGuests: next })
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({ includeGuests: next }));
      const confirmed = data?.includeGuests !== undefined ? Boolean(data.includeGuests) : next;
      try {
        localStorage.setItem('mn_include_guests', String(confirmed));
      } catch (_) {}
      setIncludeGuestsState(confirmed);
      setConfig(prev => ({ ...prev, includeGuests: confirmed }));
    } catch (_) {}
  }, [canToggleGuests, includeGuests]);

  const toggleIncludeGuests = useCallback(() => {
    if (!canToggleGuests) return;
    setIncludeGuests(!includeGuests);
  }, [canToggleGuests, includeGuests, setIncludeGuests]);

  const refreshConfig = useCallback(() => {
    return fetch('/api/config')
      .then(r => r.json())
      .then(d => {
        if (d) {
          setConfig(prev => ({ ...prev, ...d }));
          if (d.includeGuests !== undefined) {
            setIncludeGuestsState(Boolean(d.includeGuests));
            try {
              localStorage.setItem('mn_include_guests', String(Boolean(d.includeGuests)));
            } catch (_) {}
          }
        }
        return d;
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshConfig();
  }, [refreshConfig]);

  return (
    <AppConfigContext.Provider value={{
      ...config,
      includeGuests,
      canToggleGuests,
      setIncludeGuests,
      toggleIncludeGuests,
      refreshConfig
    }}>
      {children}
    </AppConfigContext.Provider>
  );
}

export function useAppConfig() {
  return useContext(AppConfigContext);
}
