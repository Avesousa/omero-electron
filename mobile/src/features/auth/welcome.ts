/** Título del login: saluda por el nombre si se sabe quién entró la última vez en este celular. */
export function welcomeTitle(lastName: string | null | undefined): string {
  const first = lastName?.trim().split(/\s+/)[0]
  return first ? `¡Bienvenido, ${first}!` : 'Bienvenido de vuelta'
}
