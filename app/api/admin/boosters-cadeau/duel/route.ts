import { NextResponse } from 'next/server';
import { toResponse } from '@/lib/api/errors';
import { guard, ok } from '@/lib/api/respond';
import { boostersEnDuelSchema } from '@/lib/api/schemas';
import { getStore } from '@/lib/db/store';
import { LIMITS } from '@/lib/security/ratelimit';
import { regleBoostersEnDuel } from '@/lib/services/packs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Assez de registre pour une saison de subs. */
const REGISTRE_SUBS = 5000;

/**
 * Met en jeu dans les duels les boosters cadeau d'un viewer — tous ceux qui
 * lui restent —, ou les en retire (Modération → Tableau de bord, 30/11/2026).
 * Un duel gagné peut alors en faire tomber un (`tireBoosterDuel`).
 */
export async function POST(request: Request): Promise<NextResponse> {
  const g = await guard(request, {
    scope: 'admin-boosters-en-duel',
    role: 'admin',
    limit: LIMITS.mutation,
    schema: boostersEnDuelSchema,
  });
  if (!g.ok) return g.response;

  try {
    // Le registre se lit à part : il dit ce qu'il reste à chaque viewer.
    const registre = await getStore().subsTwitch(REGISTRE_SUBS);
    return ok(
      await getStore().transaction((db) =>
        regleBoostersEnDuel(db, registre, g.body.donateur, g.body.actif, g.session?.sub ?? 'admin'),
      ),
    );
  } catch (error) {
    return toResponse(error);
  }
}
