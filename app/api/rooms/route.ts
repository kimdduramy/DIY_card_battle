import { RoomError, roomStore } from "@/lib/room/store.mjs";

export const dynamic = "force-dynamic";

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
    { error: { code: "INTERNAL_ERROR", message: "방을 만들지 못했습니다." } },
    { status: 500 },
  );
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { capacity?: number };
    const session = roomStore.createRoom({ capacity: body.capacity });
    return Response.json(session, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
