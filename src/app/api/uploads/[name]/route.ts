import { readUploadedImage } from "@/lib/uploads/storage";

/** Serve as imagens enviadas pelo painel a partir do diretório UPLOAD_DIR. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ name: string }> }
) {
  const { name } = await context.params;
  const file = await readUploadedImage(name);
  if (!file) {
    return new Response("Imagem não encontrada.", { status: 404 });
  }
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.mime,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
