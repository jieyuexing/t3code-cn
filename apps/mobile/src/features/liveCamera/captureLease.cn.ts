// fork：相机和麦克风在 App 内各只能有一个使用者。expo-camera 会解绑全 App 的相机，两路录音也会互相静音，
// 所以先占用再打开；占不到就由后来的一方报错。
function createLease() {
  let held = false;
  return {
    get held() {
      return held;
    },
    /** 占到就返回释放函数，已被占用返回 null。 */
    acquire(): (() => void) | null {
      if (held) return null;
      held = true;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        held = false;
      };
    },
  };
}

export const cameraLease = createLease();
export const microphoneLease = createLease();
