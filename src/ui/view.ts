export interface View {
  element: HTMLElement;
  /** Wczytuje aktualny stan z bazy: przy otwarciu i po powrocie aplikacji z tła. */
  refresh(): Promise<void>;
  destroy(): void;
}
