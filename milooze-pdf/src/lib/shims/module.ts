/**
 * Substitut navigateur du module Node « module » : le chargeur Emscripten de
 * HarfBuzz ne l'importe que sous Node (branche jamais exécutée ici).
 */
export function createRequire(): never {
  throw new Error('createRequire est indisponible dans le navigateur');
}

export default { createRequire };
