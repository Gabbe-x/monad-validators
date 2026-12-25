import { badNetwork, json, parseNetwork } from "@/lib/api";
import { isValidatorId } from "@/lib/format";
import { getValidatorDetail } from "@/lib/model";

export const revalidate = 60;

export async function GET(_req: Request, { params }: { params: Promise<{ network: string; id: string }> }) {
  const { network, id } = await params;
  const net = parseNetwork(network);
  if (!net) return badNetwork(network);
  if (!isValidatorId(id)) return json({ error: "validator id must be a positive safe integer" }, 0, 400);
  const d = await getValidatorDetail(net, Number(id));
  if (!d) return json({ error: `validator ${id} is not registered` }, 0, 404);
  return json(d, 60);
}
