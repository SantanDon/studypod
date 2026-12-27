import { createContext, useContext } from 'react';

export const SourceImportContext = createContext<() => void>(() => {});
export const useOpenSourceImport = () => useContext(SourceImportContext);
