const ADMIN_STORAGE_KEY = 'remnants_admin_access_v1';
const PREVIEW_PUBLIC_STORAGE_KEY = 'remnants_preview_public_ui_v1';

export interface DevAccessEvaluation {
  isLocalHost: boolean;
  adminUnlocked: boolean;
  canAccessDevTools: boolean;
  nextStoredAdminFlag: '1' | null;
}

export function evaluateDevAccess(
  hostname: string,
  search: string,
  isViteDev: boolean,
  storedAdminFlag: string | null
): DevAccessEvaluation {
  const loweredHost = (hostname || '').trim().toLowerCase();
  const isLocalHost =
    isViteDev ||
    loweredHost === 'localhost' ||
    loweredHost === '127.0.0.1' ||
    loweredHost === '::1' ||
    loweredHost === '[::1]' ||
    loweredHost.endsWith('.local');

  const params = new URLSearchParams(search || '');
  const rawAdmin = params.get('admin') ?? params.get('dev');

  let nextStoredAdminFlag: '1' | null = storedAdminFlag === '1' ? '1' : null;
  if (rawAdmin === '1' || rawAdmin === 'true') {
    nextStoredAdminFlag = '1';
  } else if (rawAdmin === '0' || rawAdmin === 'false') {
    nextStoredAdminFlag = null;
  }

  const adminUnlocked = nextStoredAdminFlag === '1';
  return {
    isLocalHost,
    adminUnlocked,
    canAccessDevTools: isLocalHost || adminUnlocked,
    nextStoredAdminFlag,
  };
}

export function resolveBrowserDevAccess(): DevAccessEvaluation {
  if (typeof window === 'undefined') {
    return {
      isLocalHost: false,
      adminUnlocked: false,
      canAccessDevTools: false,
      nextStoredAdminFlag: null,
    };
  }

  let storedFlag: string | null = null;
  try {
    storedFlag = window.localStorage.getItem(ADMIN_STORAGE_KEY);
  } catch {
    // Ignore restricted storage contexts
  }

  const isViteDev = Boolean(import.meta.env?.DEV);
  const evaluated = evaluateDevAccess(
    window.location.hostname,
    window.location.search,
    isViteDev,
    storedFlag
  );

  try {
    if (evaluated.nextStoredAdminFlag === '1') {
      window.localStorage.setItem(ADMIN_STORAGE_KEY, '1');
    } else {
      window.localStorage.removeItem(ADMIN_STORAGE_KEY);
    }
  } catch {
    // Ignore restricted storage contexts
  }

  return evaluated;
}

export function loadPreviewPublicUiFlag(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(PREVIEW_PUBLIC_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function savePreviewPublicUiFlag(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (enabled) {
      window.localStorage.setItem(PREVIEW_PUBLIC_STORAGE_KEY, '1');
    } else {
      window.localStorage.removeItem(PREVIEW_PUBLIC_STORAGE_KEY);
    }
  } catch {
    // Ignore restricted storage contexts
  }
}
