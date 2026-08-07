export function GET() {
  return Response.json({
    ok: true,
    service: "diy-card-game",
    persistence: "memory",
  });
}
