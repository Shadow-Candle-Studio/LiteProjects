# coinduel2d美术管线需求
不要阅读本目录其他文档

## 实现技术
html+js,不要vue或其他框架


## 登录页面
打开页面，首先进行用户登录鉴权。

## 模块选择页面
1，关卡编辑（点击进入关卡编辑页面，链接留空）
2，美术编辑（点击进入美术任务页面）

## 美术任务页面
页面分为2个板块：
顶部：用户登录信息。放在顶部最右侧。
剩余：显示任务列表


### 任务列表
页面显示工作任务列表，采用滚动表格实现，表项包括：asset_id,final_prompt,ref_image,status
status:包括pending/aproved/rejected/processing
ref_image:显示指定url的图片

### 任务列表项
对于status=pending项目，右边多一个“上传图片”的按钮

#### 任务列表状态过滤器
根据status过滤

#### 翻页功能

## 测试数据
产生20条测试数据

