import { createContext, useContext } from 'react';
export const DashContext = createContext(null);
export const useDash = () => useContext(DashContext);
