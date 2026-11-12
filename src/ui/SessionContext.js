import { createContext, useContext } from 'react';
import { useStore } from '../lib/store.js';

export const SessionContext = createContext(null);

export const useSession = () => useContext(SessionContext);

/** Subscribe to one slice of session state. `selector` must be stable (module scope). */
export const useSessionState = (selector) => useStore(useSession().store, selector);
