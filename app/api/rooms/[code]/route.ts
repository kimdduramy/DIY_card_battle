import { RoomError, roomStore } from "@/lib/room/store.mjs";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ code: string }> | { code: string };
};

async function getCode(context: RouteContext) {
  return (await context.params).code;
}

function errorResponse(error: unknown) {
  if (error instanceof RoomError) {
    return Response.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status },
    );
  }

  if (error instanceof SyntaxError) {
    return Response.json(
      { error: { code: "INVALID_JSON", message: "요청 형식이 올바르지 않습니다." } },
      { status: 400 },
    );
  }

  return Response.json(
    { error: { code: "INTERNAL_ERROR", message: "방 요청을 처리하지 못했습니다." } },
    { status: 500 },
  );
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const playerId = new URL(request.url).searchParams.get("playerId");
    return Response.json({
      room: roomStore.getRoom(await getCode(context), playerId),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(_request: Request, context: RouteContext) {
  try {
    const session = roomStore.joinRoom(await getCode(context));
    return Response.json(session, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const body = (await request.json()) as {
      action?:
        | "ready"
        | "start"
        | "opening-character"
        | "turn-character"
        | "vacant-character"
        | "champion-turn-end"
        | "champion-swap"
        | "champion-withdraw"
        | "champion-effect"
        | "turn-effect"
        | "reaction-claim"
        | "reaction-joker"
        | "joker-confirm";
      playerId?: string;
      ready?: boolean;
      deckCards?: unknown[];
      cardInstanceId?: string;
      expectedRevision?: number;
      abilitySelection?: {
        cardInstanceIds?: string[];
        replacementInstanceId?: string;
        slotIndex?: number;
        byProgramId?: Record<string, {
          cardInstanceIds?: string[];
          replacementInstanceId?: string;
          slotIndex?: number;
        }>;
      };
    };
    const code = await getCode(context);
    let room;
    if (body.action === "start") {
      room = roomStore.startGame(code, body.playerId);
    } else if (body.action === "opening-character") {
      room = roomStore.submitOpeningCharacter(
        code,
        body.playerId,
        body.cardInstanceId,
        body.expectedRevision,
      );
    } else if (body.action === "turn-character") {
      room = roomStore.submitTurnCharacterCard(
        code,
        body.playerId,
        body.cardInstanceId,
        body.expectedRevision,
      );
    } else if (body.action === "vacant-character") {
      room = roomStore.submitVacantChampionCard(
        code,
        body.playerId,
        body.cardInstanceId,
        body.expectedRevision,
        body.abilitySelection,
      );
    } else if (body.action === "champion-turn-end") {
      room = roomStore.finishChampionMainTurn(
        code,
        body.playerId,
        body.expectedRevision,
      );
    } else if (body.action === "champion-swap") {
      room = roomStore.swapChampionCard(
        code,
        body.playerId,
        body.cardInstanceId,
        body.expectedRevision,
      );
    } else if (body.action === "champion-withdraw") {
      room = roomStore.withdrawChampionCard(
        code,
        body.playerId,
        body.expectedRevision,
      );
    } else if (body.action === "champion-effect") {
      room = roomStore.submitChampionEffectCard(
        code,
        body.playerId,
        body.cardInstanceId,
        body.expectedRevision,
      );
    } else if (body.action === "turn-effect") {
      room = roomStore.submitTurnEffectCard(
        code,
        body.playerId,
        body.cardInstanceId ?? null,
        body.expectedRevision,
        body.abilitySelection,
      );
    } else if (body.action === "reaction-claim") {
      room = roomStore.claimReaction(
        code,
        body.playerId,
        body.expectedRevision,
      );
    } else if (body.action === "reaction-joker") {
      room = roomStore.submitJokerCard(
        code,
        body.playerId,
        body.cardInstanceId,
        body.expectedRevision,
        body.abilitySelection,
      );
    } else if (body.action === "joker-confirm") {
      room = roomStore.confirmJokerCard(
        code,
        body.playerId,
        body.cardInstanceId,
        body.expectedRevision,
      );
    } else {
      room = roomStore.setPlayerReady(code, body.playerId, body.ready, body.deckCards);
    }
    return Response.json({ room });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const body = (await request.json()) as { playerId?: string };
    const room = roomStore.leaveRoom(await getCode(context), body.playerId);
    return Response.json({ room });
  } catch (error) {
    return errorResponse(error);
  }
}
