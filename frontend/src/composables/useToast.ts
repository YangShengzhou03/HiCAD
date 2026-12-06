/* toast：统一走 Element Plus 的 ElNotification（全量引入，全局可用）。 */
import { ElNotification } from 'element-plus';

export function toast(msg: string, ms = 2600): void {
  ElNotification({
    message: msg,
    duration: ms
  });
}
