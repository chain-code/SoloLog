import { z } from "zod";

export const retired = (id: string) => `.solobase/deleted/${z.uuid().parse(id)}.json`;

