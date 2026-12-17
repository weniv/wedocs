// DOCX의 AI 편집 명령 목록 (명령 이름·결과 글은 common/commands.js가 형식마다 같게 맞춘다).
import { OpError, createCommands } from "../common/commands.js";
import * as ops from "./ops.js";

export { OpError };

export const { READ_COMMANDS, EDIT_COMMANDS, isReadCommand, isEditCommand, runCommand } = createCommands(ops);
