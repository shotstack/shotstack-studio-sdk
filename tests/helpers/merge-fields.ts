import type { Edit } from "@core/edit-session";
import type { MergeFieldService } from "@core/merge";

export default function mergeFieldsOf(edit: Edit): MergeFieldService {
	return (edit as unknown as { mergeFieldService: MergeFieldService }).mergeFieldService;
}
