# fnOS-Apps · 飞牛 fnOS 应用

## GyroView 全景素材查看器

在电脑浏览器查看飞牛 NAS 上的影石 INSV 全景原片和 LRV 预览，支持切换全景与平面视图、切换分片和查看陀螺仪数据。

### 下载安装包

[x86_64 V2.0.0 正式版](https://github.com/loveElysia123456/fnOS-Apps/releases/download/gyroview-v2.0.0/gyroview-fnos-v2.0.0.fpk) · [ARM V2.0.0](https://github.com/loveElysia123456/fnOS-Apps/releases/download/gyroview-v2.0.0/gyroview-fnos-v2.0.0-arm.fpk)

已安装 x86_64 正式版 V1.0.0 或 V1.0.1 的用户，可在飞牛应用中心选择「手动安装」，上传新版 FPK 直接更新，无需卸载。更新后请重新打开播放器页面。覆盖升级已在本地模拟，尚未在飞牛真机上验证。

ARM V2.0.0 使用独立应用 ID `gyroview-arm`，不会覆盖旧版 ARM 测试版。首次安装后请单独授权素材目录。

### 安装与使用

1. 确认 fnOS 版本为 1.2.0401 或以上，并已安装 Python 3。
2. 在应用中心选择「手动安装」，上传对应架构的 FPK。
3. 为应用授权素材目录。打开 LRV 预览后，如果同目录里有拍摄时间和序号匹配的原片，可点击「点击打开 INSV 原片」切换。

### 版本与源码

- [V2.0.0 · 原片与预览切换、快速预览和完整防抖](https://github.com/loveElysia123456/fnOS-Apps/releases/tag/gyroview-v2.0.0)
- [v1.0.1 · 双架构安装包、源码与更新说明](https://github.com/loveElysia123456/fnOS-Apps/releases/tag/gyroview-v1.0.1) · [x86_64 v1.0.1](https://github.com/loveElysia123456/fnOS-Apps/releases/download/gyroview-v1.0.1/gyroview-fnos-v1.0.1.fpk)
- [v1.0.0 · 首个公开版本及源码](https://github.com/loveElysia123456/fnOS-Apps/releases/tag/gyroview-v1.0.0)

### ARM 源码

- ARM v2.0.0 · [浏览源码与打包说明](./gyroview/arm/v2.0.0/) · [下载源码 ZIP](https://github.com/loveElysia123456/fnOS-Apps/releases/download/gyroview-v2.0.0/gyroview-fnos-v2.0.0-arm-github.zip)
- [ARM v0.1.0 测试版](https://github.com/loveElysia123456/fnOS-Apps/releases/download/gyroview-v1.0.1/gyroview-fnos-v0.1.0-arm-test.fpk) · [浏览源码与打包说明](./gyroview/arm/v0.1.0/) · [下载源码 ZIP](https://github.com/loveElysia123456/fnOS-Apps/releases/download/gyroview-v1.0.1/gyroview-fnos-v0.1.0-arm-test-github.zip)

源码包内含应用文件、打包脚本和上游许可，播放器以打包后的浏览器代码提供。

## 许可证

本项目自有代码和打包脚本采用 [GNU GPL v3.0](LICENSE)。GyroView 上游代码保留 MIT 许可及版权声明，其他第三方组件沿用各自许可。
