#!/usr/bin/env bash
# 把自动发布要用的令牌存进 GitHub 仓库的 Actions secrets（粘贴时不显示，不写进任何文件）。
# 现在 GitHub Actions 只用到 EDGEONE_API_TOKEN；Worker 由 Cloudflare Workers Builds 发布，不用令牌。cloudflare 那段留着，以后要改回 Actions 发布 Worker 时再用。
# 用法：bash scripts/set_deploy_secrets.sh            两个都存
#       bash scripts/set_deploy_secrets.sh edgeone    只换 EdgeOne 的
#       bash scripts/set_deploy_secrets.sh cloudflare 只换 Cloudflare 的
#       bash scripts/set_deploy_secrets.sh edgeone-cli 不用复制粘贴：直接用 npx edgeone login 时自动生成、存在 ~/.edgeone 的令牌（永不过期）
# 需要：gh 已登录、能改这个仓库；Mac 上会用 open 打开控制台网页。
set -euo pipefail
REPO=georageti/chuanting
want="${1:-all}"

if [[ $want == edgeone-cli ]]; then
  tok=$(python3 -I - <<'PY'
import glob, json, os, sys
for p in glob.glob(os.path.expanduser('~/.edgeone/*')):
    try:
        d = json.load(open(p))
    except Exception:
        continue
    if isinstance(d, dict) and d.get('key') == 'eo_token' and (d.get('value') or {}).get('Token'):
        print(d['value']['Token'], end='')
        sys.exit(0)
sys.exit('没找到 edgeone login 存下的令牌：先在 room/ 里跑 npx edgeone login 登录一次')
PY
)
  printf %s "$tok" | gh secret set EDGEONE_API_TOKEN -R "$REPO"
  unset tok
  echo "已把 EdgeOne 令牌存进 GitHub（值没有显示出来）。"
  gh secret list -R "$REPO"
  exit 0
fi

if [[ $want == all || $want == cloudflare ]]; then
  echo
  echo "① Cloudflare 令牌（浏览器马上打开 API 令牌页）"
  echo "   点“创建令牌” → “编辑 Cloudflare Workers”模板 → “使用模板”"
  echo "   账户资源：选你的账户；区域资源：特定区域 chuanstudio.cn"
  echo "   → “继续以显示摘要” → “创建令牌” → 复制令牌，回到这里粘贴"
  open "https://dash.cloudflare.com/profile/api-tokens" 2>/dev/null || true
  gh secret set CLOUDFLARE_API_TOKEN -R "$REPO"
fi

if [[ $want == all || $want == edgeone ]]; then
  echo
  echo "② EdgeOne 令牌（浏览器马上打开 Makers 控制台）"
  echo "   在“设置”标签里（窗口窄时要往右找），确认右上的工作空间是 chuanting-web 所在的那个"
  echo "   “API Token” → “创建 API Token”，描述写“GitHub 自动发布”，过期时间选“永久有效”"
  echo "   → 复制令牌，回到这里粘贴"
  open "https://console.cloud.tencent.com/edgeone/makers" 2>/dev/null || true
  gh secret set EDGEONE_API_TOKEN -R "$REPO"
fi

echo
echo "现在仓库里的 secret："
gh secret list -R "$REPO"
echo "好了，回到对话里说一声。"
