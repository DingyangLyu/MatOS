# MatOS 团队部署

默认的 ./deploy.sh 仍然启动个人版。团队部署使用完整版的登录注册、管理后台、个人资料、项目分享和邀请导入界面。网关在宿主机上验证身份，每个账户使用独立的 OpenDesign、DSH 进程和 Docker 数据卷。个人版数据不会自动导入团队版。

## 首次启动

在同一台主机准备 Node.js 24、支持 BuildKit 和 volume-subpath 的 Docker Engine 26 或更新版本，以及 Bash。运行网关的系统账户需要访问本机 Docker，普通成员无需 Docker 权限。首次构建需要联网获取 Node、Bun 和锁定的依赖。

~~~sh
./deploy.sh --multi-user
~~~

根据提示输入首位管理员的邮箱和至少 12 位密码。默认访问 **http://localhost:17474**。管理员登录后在 Overview 点击 Open MatOS.ai 进入工作区。普通用户登录后直接打开 OpenDesign。工作区首次启动可能需要数秒。首次使用可在原有的模型设置页保存个人 API Key。

管理员账户只在首次初始化时写入。无人值守安装可用 MATOS_TEAM_ADMIN_EMAIL 和 MATOS_TEAM_ADMIN_PASSWORD_FILE 指定邮箱及仅当前用户可读的密码文件。请将文件放在代码仓库之外。默认端口若与个人实例冲突，启动前设置 MATOS_TEAM_PORT。

~~~sh
./deploy.sh --multi-user status
./deploy.sh --multi-user stop
./deploy.sh --multi-user start
~~~

serve 供进程管理器前台运行。升级代码后，先通知成员保存正在执行的工作，再依次执行 stop、build、start。停止服务会关闭当前部署的容器，保留数据卷。请勿用 Docker 的卷清理命令删除这些卷。

## 账户、用量与协作

1. 成员在登录页选择 Register with email。管理员在 Users 批准、拒绝、禁用或重新启用账户。这里不发送验证邮件，管理员应独立核实申请人的身份。禁用会撤销全部登录会话和运行中的工作区，也会断开仍挂载该成员资源的协作者工作区。
2. 在工作区的个人资料页查看当前身份和用量。管理员在 Resources 查看各用户的 Token、会话、消息和工具调用统计，可刷新运行中的工作区。网关在打开工作区时和每五分钟采集一次。已停止的工作区显示上次快照。数据来源为工作区本地记录，适用于团队分析，不作为独立计费凭证。Logs 显示最近的账号操作。
3. 在自己的工作区新建项目。打开左侧“共享项目”，设置邀请人数和有效期，把生成的链接交给已批准的成员。对方可直接打开或在项目页“导入共享内容”中粘贴。接受后，该项目原目录挂载到协作者容器，双方共同读写。只支持默认个人项目位置下的独立项目目录。来自他人的项目不能再次授权。
4. 在“项目资产”选择资产后点击“保存并共享所选资产”。接收方只挂载这次导出的只读快照，包含可导出的依赖，不获得源项目。目录需要标准 asset.json 和入口文件，整包最多 10 MiB、256 个文件。隐藏文件、密钥文件、链接和外部目录不应包含在资产中。名称冲突时先撤销旧授权再重新分享。
5. 链接到期或次数用完会停止新成员加入。所有者可以在原弹窗中撤销链接，同时终止该链接授予的访问。接受邀请和撤销已生效的授权都会重新加载受影响的工作区，可能中断任务。撤销不能收回已复制的内容。
6. 只向可信成员共享目录，项目中的文件、项目内资产和会话可能对所有协作者可见。避免把密钥、个人数据或不应共享的模型输入放在项目里。共享的脚本、工具和提示词需要按来源审查。

## 网络与数据

网关只监听本机回环地址，每人使用独立的浏览器来源。单机或 SSH 转发测试时用支持 *.localhost 的浏览器，转发网关端口即可。生产内网访问需将 MATOS_TEAM_ORIGIN 设为固定 HTTPS 地址，并把该域名及其下的单级通配域名指向同一反向代理。代理需保留原始 Host，支持流式响应，并给工作区冷启动留出至少 180 秒。不要单独公布容器端口。

~~~sh
export MATOS_TEAM_ORIGIN=https://matos.example.org
export MATOS_TEAM_PORT=17474
export MATOS_TEAM_DIR="$HOME/.local/state/matos-team"
export MATOS_TEAM_CPUS=2
export MATOS_TEAM_MEMORY=4g
./deploy.sh --multi-user start
~~~

未设置 MATOS_TEAM_DIR 时使用 XDG_STATE_HOME 下的 matos-team，默认在 ~/.local/state/matos-team。gateway 目录包含账户数据库、会话、授权、审计和统计，需限制访问。登录密钥、个人文件和 DSH 历史存放在对应用户的数据卷中。备份时同时保留 gateway 目录和本部署前缀下的 Docker 卷，建议先停止网关。切换状态目录会产生独立的部署标识。

MATOS_TEAM_REGISTRATION=off 可以关闭公开申请。MATOS_TEAM_IMAGE 选择本地工作区镜像，默认 matos-team-workspace:local。请按机器容量配置并发人数，按需启动的工作区默认各限制 2 核、4 GiB。此模式不需要 OpenVSCode、Gitea 或指定的云存储。容器不挂载 Docker 套接字，独立数据卷也不限制出站联网，请按部署环境单独设置网络和磁盘配额。

## 验证

~~~sh
node --test team/test/team.test.mjs
./deploy.sh --multi-user build
MATOS_TEAM_TEST_IMAGE=matos-team-workspace:local node --test team/test/team.test.mjs
~~~

第二次运行会创建临时账号和真实容器，验证登录、撤销、项目双向读写、凭据隔离、只读资产和用量统计。测试使用独立的部署命名空间并清理测试卷，不调用付费模型。
