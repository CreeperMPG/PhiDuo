# Phi Duo 本地曲库服务

从仓库根目录运行 `dotnet run --project backend`。服务监听 `0.0.0.0:19831`，本机访问 `http://localhost:19831`，其他设备使用运行后端的电脑的局域网 IPv4 地址。另开终端，在 `frontend` 运行 `pnpm dev`，Vite 会把浏览器的 `/chart` 请求转发给后端。

后端默认读取可执行文件旁的 `chart-library.local.json`，可在控制台用 `import` 创建。开发时也可通过 `dotnet run --project backend -- --library-config <配置文件的绝对路径>` 显式使用源码目录的本地配置。配置中的相对路径以配置文件所在目录为准。

未配置曲包时，网页曲库为空。后端启动时会在后台扫描缺少索引的曲包，第一次读取该曲包索引的请求会等扫描完成。程序首次自动索引时，会在可执行文件旁创建 `chart-indexes` 缓存目录。更换谱面文件后，可以执行 `index phigros` 主动重建。临时导入由前端处理。

## 控制台曲包管理

- `list` 查看已配置的曲包和目录。
- `import my-pack "D:/Music/My Pack"` 将本地目录加到曲库。目录已有 `index.json` 时沿用该索引，否则尝试递归扫描 PEZ。目录路径写进本地 JSON，谱面文件仍从原目录读取。
- `index my-pack` 重新扫描 PEZ，更新程序运行时的索引缓存。刷新网页即可使用。
- `open` 用默认浏览器打开 `http://localhost:19831/`。
- `help` 查看命令，`exit` 关闭后端。

## 由后端直接提供网页

在 `frontend` 运行 `pnpm build:backend`，生成的网页会写入 `backend/wwwroot`。该命令会跳过 `frontend/public/chart`，因此曲库请求仍由后端接口处理。运行或重启后端后，直接打开 `http://localhost:19831/` 即可游玩，这种方式无需启动 Vite。
