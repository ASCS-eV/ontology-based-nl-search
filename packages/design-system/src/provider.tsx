import { createContext, createElement, type ReactNode, useContext } from 'react'

import type { DesignSystem } from './registry'

const DesignSystemContext = createContext<DesignSystem | null>(null)

export interface DesignSystemProviderProps {
  system: DesignSystem
  /**
   * When true, wraps children in `<div className="ds-root" data-theme={system.brand.theme}>`
   * so embedded/multi-theme apps can scope CSS variables without mutating `document.documentElement`.
   */
  applyTheme?: boolean
  children: ReactNode
}

/**
 * Provides the active design system to the tree. Swap the `system` prop
 * (driven by config) to exchange the entire component library and branding.
 */
export function DesignSystemProvider({
  system,
  applyTheme = false,
  children,
}: DesignSystemProviderProps): ReactNode {
  const content = applyTheme
    ? createElement('div', { className: 'ds-root', 'data-theme': system.brand.theme }, children)
    : children
  return createElement(DesignSystemContext.Provider, { value: system }, content)
}

/** Access the active design system. Throws if used outside the provider. */
export function useDesignSystem(): DesignSystem {
  const ctx = useContext(DesignSystemContext)
  if (!ctx) {
    throw new Error('useDesignSystem must be used within a <DesignSystemProvider>')
  }
  return ctx
}

/** Convenience hook for the active design system's primitive components. */
export function useComponents(): DesignSystem['components'] {
  return useDesignSystem().components
}
