/* 码镜 CodeLens · 常见内置库函数词典（本地离线讲解用） */
(function () {
  'use strict';

  const P = (name, desc) => ({ name, desc });
  const E = (kind, desc, params, returns, sig) => ({ kind, desc, params: params || [], returns: returns || '', sig: sig || '' });

  const python = {
    print: E('builtin', '把值输出到控制台（标准输出），调试时最常用的观察手段。', [P('*values', '要打印的一个或多个值'), P('sep', '多个值之间的分隔符，默认空格'), P('end', '结尾字符，默认换行')], 'None', 'print(*values, sep=" ", end="\\n")'),
    len: E('builtin', '返回对象的长度：字符串的字符数、列表/元组的元素个数、字典的键数量。', [P('obj', '要测量长度的对象')], 'int', 'len(obj)'),
    range: E('builtin', '生成一个整数序列，常配合 for 循环控制次数。', [P('start', '起始值（省略时从 0 开始）'), P('stop', '结束值（不包含）'), P('step', '步长，默认 1，可为负数')], 'range 对象', 'range(stop) / range(start, stop[, step])'),
    int: E('builtin', '把字符串或浮点数转换为整数（向下取整/截断）。', [P('x', '要转换的值')], 'int'),
    str: E('builtin', '把任意对象转换为字符串。', [P('obj', '要转换的对象')], 'str'),
    float: E('builtin', '把字符串或整数转换为浮点数。', [P('x', '要转换的值')], 'float'),
    input: E('builtin', '从标准输入读取一行文本，返回字符串。', [P('prompt', '显示给用户的提示语')], 'str'),
    sum: E('builtin', '对可迭代对象中的所有元素求和。', [P('iterable', '数字序列'), P('start', '初始值，默认 0')], '数字', 'sum(iterable, start=0)'),
    min: E('builtin', '返回可迭代对象中的最小值，或若干参数中的最小值。', [P('*args', '要比较的值或一个可迭代对象'), P('key', '可选的比较函数')], '最小值'),
    max: E('builtin', '返回可迭代对象中的最大值，或若干参数中的最大值。', [P('*args', '要比较的值或一个可迭代对象'), P('key', '可选的比较函数')], '最大值'),
    sorted: E('builtin', '返回排序后的新列表，不修改原对象。', [P('iterable', '要排序的序列'), P('key', '排序依据函数'), P('reverse', '是否降序')], 'list', 'sorted(iterable, key=None, reverse=False)'),
    enumerate: E('builtin', '遍历时同时获得下标和元素。', [P('iterable', '要遍历的序列'), P('start', '下标起始值')], 'enumerate 对象'),
    zip: E('builtin', '把多个序列按位置打包成元组，长度以最短的为准。', [P('iterables', '一个或多个序列')], 'zip 对象'),
    map: E('builtin', '对序列中每个元素应用同一个函数，返回迭代器。', [P('func', '处理函数'), P('iterable', '输入序列')], 'map 对象'),
    filter: E('builtin', '保留使函数返回真值的元素。', [P('func', '判断函数'), P('iterable', '输入序列')], 'filter 对象'),
    open: E('builtin', '打开文件，返回文件对象；常用 with 语句自动关闭。', [P('file', '文件路径'), P('mode', '打开模式：r/w/a/b'), P('encoding', '文本编码')], '文件对象'),
    isinstance: E('builtin', '判断对象是否属于某个类型，返回布尔值。', [P('obj', '待判断对象'), P('classinfo', '类型或类型元组')], 'bool'),
    append: E('builtin', '列表方法：在末尾追加一个元素，原地修改列表。', [P('item', '要追加的元素')], 'None'),
    extend: E('builtin', '列表方法：把另一个可迭代对象的元素逐个追加进来。', [P('iterable', '提供元素的序列')], 'None'),
    pop: E('builtin', '移除并返回指定位置的元素（列表）或指定键的值（字典）。', [P('index/key', '位置或键'), P('default', '字典找不到键时的默认值')], '被移除的元素'),
    get: E('builtin', '字典方法：安全地按键取值，键不存在时返回默认值而不报错。', [P('key', '要查找的键'), P('default', '键不存在时的默认值')], '值'),
    keys: E('builtin', '字典方法：返回所有键的视图。', [], 'dict_keys'),
    values: E('builtin', '字典方法：返回所有值的视图。', [], 'dict_values'),
    items: E('builtin', '字典方法：返回键值对视图，常用于 for 遍历。', [], 'dict_items'),
    sort: E('builtin', '列表方法：原地排序，直接修改列表本身。', [P('key', '排序依据函数'), P('reverse', '是否降序')], 'None'),
    join: E('builtin', '字符串方法：用当前字符串作为分隔符拼接序列。', [P('iterable', '字符串序列')], 'str'),
    split: E('builtin', '字符串方法：按分隔符切分为列表。', [P('sep', '分隔符，省略时按空白切分'), P('maxsplit', '最多切分次数')], 'list'),
    strip: E('builtin', '字符串方法：去掉首尾空白字符（或指定字符）。', [P('chars', '要移除的字符集合')], 'str'),
    replace: E('builtin', '字符串方法：把子串替换为新内容。', [P('old', '被替换的内容'), P('new', '替换后的内容')], 'str'),
    upper: E('builtin', '字符串方法：转换为大写。', [], 'str'),
    lower: E('builtin', '字符串方法：转换为小写。', [], 'str'),
    format: E('builtin', '字符串方法：按模板填充内容。', [P('values', '填入的值'), P('kwargs', '按名字填入的值')], 'str'),
    setdefault: E('builtin', '字典方法：键存在则返回对应值，不存在则写入默认值并返回。', [P('key', '键'), P('default', '默认值')], '值'),
    copy: E('builtin', '返回对象的浅拷贝（列表/字典）。', [], '同类型对象'),
    random: E('library', 'random 模块：生成随机数。', [P('seed', '随机种子')], '模块'),
    randint: E('library', 'random.randint(a, b)：随机返回 [a, b] 之间的整数。', [P('a', '下界（含）'), P('b', '上界（含）')], 'int'),
    choice: E('library', 'random.choice(seq)：从序列中随机选一个元素。', [P('seq', '备选序列')], '元素'),
    sleep: E('library', 'time.sleep(seconds)：让程序暂停指定秒数。', [P('seconds', '暂停的秒数')], 'None'),
    time: E('library', 'time.time()：返回当前时间戳（秒）。', [], 'float'),
    defaultdict: E('library', 'collections.defaultdict：访问不存在的键时自动创建默认值。', [P('default_factory', '默认值工厂函数')], 'dict'),
    Counter: E('library', 'collections.Counter：统计每个元素出现的次数。', [P('iterable', '要统计的序列')], 'Counter'),
    deque: E('library', 'collections.deque：双端队列，两端插入/删除都是 O(1)。', [P('iterable', '初始元素'), P('maxlen', '最大长度')], 'deque'),
    array: E('library', 'numpy.array：把列表转换为 NumPy 数组。', [P('object', '输入数据'), P('dtype', '元素类型')], 'ndarray'),
    reshape: E('library', 'ndarray.reshape：在不改变数据的前提下改变数组形状。', [P('shape', '目标形状，如 (2, 3)')], 'ndarray'),
    DataFrame: E('library', 'pandas.DataFrame：创建二维表格数据结构。', [P('data', '字典/列表/数组形式的数据')], 'DataFrame'),
    head: E('library', 'DataFrame.head：查看前 n 行。', [P('n', '行数，默认 5')], 'DataFrame'),
  };

  const js = {
    'console.log': E('builtin', '输出信息到控制台，最常用的调试手段。', [P('data', '要打印的一个或多个值')], 'undefined'),
    'console.error': E('builtin', '以错误样式输出到控制台。', [P('data', '要打印的内容')], 'undefined'),
    log: E('builtin', 'console.log 的简写形式，输出内容到控制台。', [P('data', '要打印的值')], 'undefined'),
    'JSON.parse': E('builtin', '把 JSON 字符串解析为 JavaScript 对象。', [P('text', 'JSON 字符串'), P('reviver', '可选的转换函数')], 'object'),
    'JSON.stringify': E('builtin', '把 JavaScript 对象序列化为 JSON 字符串。', [P('value', '要序列化的值'), P('replacer', '过滤函数/字段数组'), P('space', '缩进空格数')], 'string'),
    parseInt: E('builtin', '把字符串解析为整数，遇到非数字字符停止。', [P('string', '要解析的字符串'), P('radix', '进制，默认 10')], 'number'),
    parseFloat: E('builtin', '把字符串解析为浮点数。', [P('string', '要解析的字符串')], 'number'),
    'Number.isNaN': E('builtin', '判断一个值是否为 NaN（比全局 isNaN 更严格）。', [P('value', '要判断的值')], 'boolean'),
    map: E('builtin', '数组方法：对每个元素执行回调，返回新数组，长度不变。', [P('callback', '(元素, 下标, 数组) => 新值'), P('thisArg', '回调中的 this')], '新数组'),
    filter: E('builtin', '数组方法：保留回调返回真值的元素，返回新数组。', [P('callback', '(元素, 下标, 数组) => 布尔值')], '新数组'),
    reduce: E('builtin', '数组方法：把数组归约为单个值（累加/累乘/统计）。', [P('callback', '(累加器, 元素, 下标) => 新累加器'), P('initial', '累加器初始值')], '任意值'),
    forEach: E('builtin', '数组方法：遍历每个元素执行回调，没有返回值。', [P('callback', '(元素, 下标, 数组) => void')], 'undefined'),
    push: E('builtin', '数组方法：在末尾添加一个或多个元素，返回新长度。', [P('items', '要添加的元素')], 'number'),
    pop: E('builtin', '数组方法：移除并返回最后一个元素。', [], '元素'),
    shift: E('builtin', '数组方法：移除并返回第一个元素。', [], '元素'),
    unshift: E('builtin', '数组方法：在开头添加元素，返回新长度。', [P('items', '要添加的元素')], 'number'),
    slice: E('builtin', '数组/字符串方法：截取一段，返回新数组/新字符串，不修改原对象。', [P('start', '起始下标（含）'), P('end', '结束下标（不含）')], '新数组/字符串'),
    splice: E('builtin', '数组方法：从指定位置删除/替换/插入元素，会修改原数组。', [P('start', '起始下标'), P('deleteCount', '删除个数'), P('items', '插入的新元素')], '被删除元素数组'),
    sort: E('builtin', '数组方法：原地排序，默认按字符串比较，数字排序需传比较函数。', [P('compareFn', '(a, b) => 负数/0/正数')], '原数组'),
    join: E('builtin', '数组方法：用分隔符把元素拼成字符串。', [P('separator', '分隔符，默认逗号')], 'string'),
    split: E('builtin', '字符串方法：按分隔符切分为数组。', [P('separator', '分隔符'), P('limit', '最多保留几段')], '数组'),
    replace: E('builtin', '字符串方法：替换第一个匹配（配合正则 /g 可全部替换）。', [P('pattern', '字符串或正则'), P('replacement', '替换内容')], 'string'),
    trim: E('builtin', '字符串方法：去掉首尾空白。', [], 'string'),
    toUpperCase: E('builtin', '字符串方法：转换为大写。', [], 'string'),
    toLowerCase: E('builtin', '字符串方法：转换为小写。', [], 'string'),
    includes: E('builtin', '判断字符串/数组是否包含某个值。', [P('searchValue', '要查找的内容')], 'boolean'),
    indexOf: E('builtin', '返回某个值第一次出现的下标，找不到返回 -1。', [P('searchValue', '要查找的值')], 'number'),
    substring: E('builtin', '字符串方法：截取两个下标之间的内容，参数会自动交换。', [P('start', '起始下标'), P('end', '结束下标')], 'string'),
    'Math.max': E('builtin', '返回一组数字中的最大值。', [P('values', '要比较的数字')], 'number'),
    'Math.min': E('builtin', '返回一组数字中的最小值。', [P('values', '要比较的数字')], 'number'),
    'Math.floor': E('builtin', '向下取整。', [P('x', '数字')], 'number'),
    'Math.random': E('builtin', '返回 [0, 1) 之间的随机小数。', [], 'number'),
    'Math.round': E('builtin', '四舍五入到最接近的整数。', [P('x', '数字')], 'number'),
    'Object.keys': E('builtin', '返回对象自身可枚举属性名组成的数组。', [P('obj', '目标对象')], '数组'),
    'Object.values': E('builtin', '返回对象自身可枚举属性值组成的数组。', [P('obj', '目标对象')], '数组'),
    'Object.entries': E('builtin', '返回对象的 [键, 值] 数组。', [P('obj', '目标对象')], '二维数组'),
    'Object.assign': E('builtin', '把一个或多个对象的属性复制到目标对象。', [P('target', '目标对象'), P('sources', '来源对象')], '目标对象'),
    'Array.from': E('builtin', '把类数组/可迭代对象转换为真正的数组。', [P('iterable', '类数组或可迭代对象'), P('mapFn', '可选的映射函数')], '数组'),
    'Array.isArray': E('builtin', '判断一个值是否为数组。', [P('value', '待判断的值')], 'boolean'),
    setTimeout: E('builtin', '延迟指定毫秒后执行一次回调。', [P('callback', '要执行的函数'), P('delay', '延迟毫秒数')], '定时器 id'),
    setInterval: E('builtin', '每隔指定毫秒重复执行回调。', [P('callback', '要执行的函数'), P('delay', '间隔毫秒数')], '定时器 id'),
    fetch: E('library', '发起 HTTP 请求，返回 Promise<Response>。', [P('url', '请求地址'), P('options', 'method/headers/body 等配置')], 'Promise<Response>'),
    addEventListener: E('builtin', '为 DOM 元素注册事件监听器。', [P('type', '事件名，如 click'), P('listener', '事件处理函数'), P('options', '捕获/一次性等配置')], 'undefined'),
    querySelector: E('builtin', '返回文档中第一个匹配 CSS 选择器的元素。', [P('selector', 'CSS 选择器')], 'Element | null'),
    querySelectorAll: E('builtin', '返回所有匹配 CSS 选择器的元素集合。', [P('selector', 'CSS 选择器')], 'NodeList'),
    'Promise.all': E('builtin', '等待所有 Promise 完成，返回结果数组；任一失败则整体失败。', [P('iterable', 'Promise 数组')], 'Promise<数组>'),
    'localStorage.getItem': E('builtin', '从浏览器本地存储读取字符串。', [P('key', '键名')], 'string | null'),
    'localStorage.setItem': E('builtin', '把字符串写入浏览器本地存储。', [P('key', '键名'), P('value', '字符串值')], 'undefined'),
  };

  const java = {
    'System.out.println': E('library', '向控制台输出一行内容并换行。', [P('x', '要输出的值')], 'void'),
    'System.out.print': E('library', '向控制台输出内容，不换行。', [P('x', '要输出的值')], 'void'),
    'System.out.printf': E('library', '按格式字符串输出内容。', [P('format', '格式模板'), P('args', '填充参数')], 'PrintStream'),
    'Integer.parseInt': E('library', '把字符串解析为 int，失败抛 NumberFormatException。', [P('s', '数字字符串')], 'int'),
    'Double.parseDouble': E('library', '把字符串解析为 double。', [P('s', '数字字符串')], 'double'),
    'String.length': E('builtin', '返回字符串的字符数量。', [], 'int'),
    'String.charAt': E('builtin', '返回指定下标的字符。', [P('index', '下标，从 0 开始')], 'char'),
    'String.substring': E('builtin', '截取子串，区间为 [begin, end)。', [P('begin', '起始下标（含）'), P('end', '结束下标（不含）')], 'String'),
    'String.equals': E('builtin', '比较两个字符串内容是否相同（不要用 ==）。', [P('another', '另一个字符串')], 'boolean'),
    'String.split': E('builtin', '按正则切分字符串，返回数组。', [P('regex', '分隔正则')], 'String[]'),
    'String.indexOf': E('builtin', '返回子串第一次出现的下标，找不到返回 -1。', [P('str', '要查找的子串')], 'int'),
    'String.toUpperCase': E('builtin', '转换为大写。', [], 'String'),
    'String.trim': E('builtin', '去掉首尾空白。', [], 'String'),
    'String.valueOf': E('library', '把任意值转换为字符串。', [P('obj', '要转换的值')], 'String'),
    'Arrays.sort': E('library', '对数组进行原地排序（默认升序）。', [P('array', '要排序的数组')], 'void'),
    'Arrays.toString': E('library', '把数组内容格式化为可读字符串。', [P('array', '目标数组')], 'String'),
    'Collections.sort': E('library', '对 List 原地排序。', [P('list', '要排序的列表')], 'void'),
    'ArrayList.add': E('library', '在列表末尾添加元素。', [P('e', '要添加的元素')], 'boolean'),
    'ArrayList.get': E('library', '按索引获取列表元素。', [P('index', '下标')], 'E'),
    'ArrayList.size': E('library', '返回列表元素个数。', [], 'int'),
    'HashMap.put': E('library', '向映射中放入键值对，返回旧值。', [P('key', '键'), P('value', '值')], 'V'),
    'HashMap.get': E('library', '按键取值，不存在返回 null。', [P('key', '键')], 'V'),
    'HashMap.containsKey': E('library', '判断映射中是否存在某个键。', [P('key', '键')], 'boolean'),
    'Math.max': E('library', '返回两个数中的较大值。', [P('a', '数字'), P('b', '数字')], '数字'),
    'Math.min': E('library', '返回两个数中的较小值。', [P('a', '数字'), P('b', '数字')], '数字'),
    'Math.abs': E('library', '返回绝对值。', [P('a', '数字')], '数字'),
    'Math.pow': E('library', '返回 a 的 b 次方。', [P('a', '底数'), P('b', '指数')], 'double'),
    'Scanner.nextInt': E('library', '从输入流读取一个整数。', [], 'int'),
    'Scanner.nextLine': E('library', '读取一整行输入。', [], 'String'),
  };

  const c = {
    printf: E('library', '按格式字符串把内容输出到标准输出。', [P('format', '格式模板，如 "%d\\n"'), P('args', '与占位符对应的变量')], 'int'),
    scanf: E('library', '按格式从标准输入读取数据，需要传入变量地址。', [P('format', '格式模板'), P('args', '变量地址（如 &x）')], 'int'),
    malloc: E('library', '在堆上申请指定字节数的内存，返回指针，失败返回 NULL。', [P('size', '字节数')], 'void*'),
    calloc: E('library', '申请内存并初始化为 0。', [P('count', '元素个数'), P('size', '每个元素字节数')], 'void*'),
    free: E('library', '释放 malloc/calloc 申请的内存，避免内存泄漏。', [P('ptr', '要释放的指针')], 'void'),
    strlen: E('library', '返回字符串长度（不含结尾 \\0）。', [P('str', 'C 字符串')], 'size_t'),
    strcpy: E('library', '把源字符串复制到目标缓冲区（注意越界风险）。', [P('dest', '目标缓冲区'), P('src', '源字符串')], 'char*'),
    strcmp: E('library', '按字典序比较两个字符串，返回 0 表示相等。', [P('s1', '字符串1'), P('s2', '字符串2')], 'int'),
    memset: E('library', '把一段内存填充为指定字节值。', [P('ptr', '内存起始地址'), P('value', '填充值'), P('num', '字节数')], 'void*'),
    sizeof: E('builtin', '在编译期返回类型或对象占用的字节数。', [P('type/expr', '类型或表达式')], 'size_t'),
    puts: E('library', '输出字符串并自动换行。', [P('str', 'C 字符串')], 'int'),
    fgets: E('library', '从文件/输入流读取一行，比 gets 安全。', [P('str', '缓冲区'), P('n', '最大长度'), P('stream', '输入流')], 'char*'),
    qsort: E('library', '用快速排序对数组原地排序，需要传比较函数。', [P('base', '数组首地址'), P('nmemb', '元素个数'), P('size', '元素大小'), P('compar', '比较函数')], 'void'),
  };

  const cpp = {
    'std::cout': E('library', '标准输出流，配合 << 输出内容。', [P('value', '要输出的值')], 'ostream&'),
    'std::cin': E('library', '标准输入流，配合 >> 读取内容。', [P('variable', '接收变量')], 'istream&'),
    'std::endl': E('library', '输出换行并刷新缓冲区。', [], 'ostream&'),
    'std::sort': E('library', '对区间 [first, last) 排序，默认升序，可传比较函数。', [P('first', '起始迭代器'), P('last', '结束迭代器'), P('comp', '可选比较函数')], 'void'),
    'std::reverse': E('library', '反转区间内元素的顺序。', [P('first', '起始迭代器'), P('last', '结束迭代器')], 'void'),
    'std::max': E('library', '返回两个值中的较大者。', [P('a', '值1'), P('b', '值2')], 'T'),
    'std::min': E('library', '返回两个值中的较小者。', [P('a', '值1'), P('b', '值2')], 'T'),
    'std::swap': E('library', '交换两个变量的值。', [P('a', '变量1'), P('b', '变量2')], 'void'),
    'std::find': E('library', '在区间中线性查找某个值，返回迭代器。', [P('first', '起始迭代器'), P('last', '结束迭代器'), P('value', '要查找的值')], '迭代器'),
    'std::vector': E('library', '动态数组容器，可自动扩容。', [P('size', '初始元素个数')], 'vector'),
    push_back: E('library', '在 vector 末尾添加元素。', [P('value', '要添加的值')], 'void'),
    size: E('library', '返回容器当前元素个数。', [], 'size_t'),
    length: E('library', '返回字符串的字符数。', [], 'size_t'),
    substr: E('library', '返回子串，参数为起始位置和长度。', [P('pos', '起始位置'), P('len', '长度')], 'string'),
    'std::to_string': E('library', '把数字转换为字符串。', [P('value', '数字')], 'string'),
    'std::stoi': E('library', '把字符串转换为 int。', [P('str', '数字字符串')], 'int'),
    'std::unordered_map': E('library', '哈希表容器，平均 O(1) 查找。', [P('key/value', '键值类型')], 'unordered_map'),
    'std::priority_queue': E('library', '优先队列（默认大顶堆）。', [P('T', '元素类型'), P('Container', '底层容器'), P('Compare', '比较器')], 'priority_queue'),
  };

  const csharp = {
    'Console.WriteLine': E('library', '向控制台输出一行内容。', [P('value', '要输出的值')], 'void'),
    'Console.Write': E('library', '向控制台输出内容，不换行。', [P('value', '要输出的值')], 'void'),
    'Console.ReadLine': E('library', '读取一行输入，返回字符串。', [], 'string'),
    'int.Parse': E('library', '把字符串解析为整数。', [P('s', '数字字符串')], 'int'),
    'int.TryParse': E('library', '尝试解析整数，返回是否成功（不抛异常）。', [P('s', '输入字符串'), P('result', '输出参数')], 'bool'),
    'string.Join': E('library', '用分隔符拼接字符串数组。', [P('separator', '分隔符'), P('values', '字符串集合')], 'string'),
    'string.Split': E('library', '按分隔符切分字符串。', [P('separator', '分隔符')], 'string[]'),
    'string.IsNullOrEmpty': E('library', '判断字符串是否为 null 或空串。', [P('value', '字符串')], 'bool'),
    'List.Add': E('library', '向列表末尾添加元素。', [P('item', '元素')], 'void'),
    'List.Count': E('library', '返回列表元素个数。', [], 'int'),
    'List.Sort': E('library', '对列表原地排序。', [], 'void'),
    'Dictionary.Add': E('library', '向字典添加键值对，键重复会抛异常。', [P('key', '键'), P('value', '值')], 'void'),
    'Dictionary.TryGetValue': E('library', '安全地按键取值，返回是否找到。', [P('key', '键'), P('value', '输出参数')], 'bool'),
    'Math.Max': E('library', '返回两个数中的较大值。', [P('a', '数字'), P('b', '数字')], '数字'),
    'Math.Min': E('library', '返回两个数中的较小值。', [P('a', '数字'), P('b', '数字')], '数字'),
    'Enumerable.Select': E('library', 'LINQ：把每个元素投影为新值。', [P('selector', '映射函数')], 'IEnumerable<T>'),
    'Enumerable.Where': E('library', 'LINQ：按条件过滤元素。', [P('predicate', '过滤函数')], 'IEnumerable<T>'),
    'Enumerable.ToList': E('library', 'LINQ：把序列转换为 List。', [], 'List<T>'),
  };

  const go = {
    'fmt.Println': E('library', '输出一行内容并在参数间自动加空格。', [P('a', '要输出的值')], '(n int, err error)'),
    'fmt.Printf': E('library', '按格式字符串输出。', [P('format', '格式模板'), P('a', '填充参数')], '(n int, err error)'),
    'fmt.Sprintf': E('library', '按格式生成字符串并返回。', [P('format', '格式模板'), P('a', '填充参数')], 'string'),
    len: E('builtin', '返回字符串、切片、map 或数组的长度。', [P('v', '目标值')], 'int'),
    cap: E('builtin', '返回切片/通道的容量。', [P('v', '切片或通道')], 'int'),
    append: E('builtin', '向切片末尾追加元素，可能返回新切片。', [P('slice', '原切片'), P('elems', '追加元素')], '切片'),
    make: E('builtin', '创建切片、map 或通道并初始化。', [P('type', '类型'), P('len', '长度'), P('cap', '容量')], '对应类型'),
    copy: E('builtin', '把源切片元素复制到目标切片，返回复制个数。', [P('dst', '目标切片'), P('src', '源切片')], 'int'),
    delete: E('builtin', '从 map 中删除指定键。', [P('m', 'map'), P('key', '键')], 'void'),
    'strings.Split': E('library', '按分隔符切分字符串，返回切片。', [P('s', '字符串'), P('sep', '分隔符')], '[]string'),
    'strings.Join': E('library', '用分隔符拼接字符串切片。', [P('elems', '字符串切片'), P('sep', '分隔符')], 'string'),
    'strings.Contains': E('library', '判断字符串是否包含子串。', [P('s', '字符串'), P('substr', '子串')], 'bool'),
    'strconv.Atoi': E('library', '把字符串转换为 int。', [P('s', '数字字符串')], '(int, error)'),
    'strconv.Itoa': E('library', '把 int 转换为字符串。', [P('i', '整数')], 'string'),
    'sort.Ints': E('library', '对 int 切片升序排序。', [P('a', '整数切片')], 'void'),
    'sort.Strings': E('library', '对字符串切片排序。', [P('a', '字符串切片')], 'void'),
    'os.ReadFile': E('library', '读取整个文件内容。', [P('name', '文件路径')], '(data []byte, err error)'),
    'json.Marshal': E('library', '把 Go 值编码为 JSON 字节切片。', [P('v', '要编码的值')], '(data []byte, err error)'),
    'json.Unmarshal': E('library', '把 JSON 数据解析到目标变量。', [P('data', 'JSON 字节'), P('v', '目标指针')], 'error'),
    'time.Sleep': E('library', '让当前 goroutine 暂停一段时间。', [P('d', 'Duration')], 'void'),
  };

  const rust = {
    println: E('builtin', '按格式输出一行内容到标准输出。', [P('format', '格式字符串'), P('args', '填充参数')], '()'),
    print: E('builtin', '输出内容但不换行。', [P('format', '格式字符串')], '()'),
    eprintln: E('builtin', '输出到标准错误。', [P('format', '格式字符串')], '()'),
    format: E('builtin', '按格式生成 String，不直接输出。', [P('format', '格式字符串')], 'String'),
    vec: E('builtin', '创建 Vec 动态数组。', [P('elems', '初始元素')], 'Vec<T>'),
    len: E('builtin', '返回字符串/切片的长度。', [], 'usize'),
    push: E('builtin', '向 Vec 末尾追加元素。', [P('value', '元素')], '()'),
    pop: E('builtin', '移除并返回最后一个元素，空时返回 None。', [], 'Option<T>'),
    iter: E('builtin', '创建迭代器。', [], 'Iter'),
    collect: E('builtin', '把迭代器收集为集合类型。', [P('type', '如 Vec<_>')], '集合'),
    map: E('builtin', '对迭代器每个元素做映射，返回惰性迭代器。', [P('closure', '映射闭包')], 'Map'),
    filter: E('builtin', '按条件过滤迭代器元素。', [P('closure', '判断闭包')], 'Filter'),
    unwrap: E('builtin', '取出 Option/Result 中的值，空值会 panic。', [], 'T'),
    expect: E('builtin', '取出值，失败时 panic 并附带错误信息。', [P('msg', '错误信息')], 'T'),
    to_string: E('builtin', '把值转换为 String。', [], 'String'),
    parse: E('builtin', '把字符串解析为指定类型，返回 Result。', [], 'Result<T, E>'),
    chars: E('builtin', '把字符串按字符切分为迭代器。', [], 'Chars'),
    'HashMap::new': E('library', '创建一个空哈希表。', [], 'HashMap'),
  };

  const php = {
    echo: E('builtin', '输出一个或多个字符串。', [P('strings', '要输出的内容')], 'void'),
    print: E('builtin', '输出一个字符串并返回 1。', [P('string', '要输出的内容')], 'int'),
    count: E('builtin', '统计数组元素个数或对象属性数。', [P('value', '数组/可数对象')], 'int'),
    strlen: E('builtin', '返回字符串字节长度。', [P('string', '字符串')], 'int'),
    explode: E('builtin', '按分隔符把字符串切分为数组。', [P('separator', '分隔符'), P('string', '字符串')], 'array'),
    implode: E('builtin', '把数组元素拼接为字符串。', [P('separator', '分隔符'), P('array', '数组')], 'string'),
    array_push: E('builtin', '向数组末尾追加元素。', [P('array', '目标数组'), P('values', '追加的值')], 'int'),
    array_map: E('builtin', '对数组每个元素应用回调，返回新数组。', [P('callback', '回调函数'), P('array', '输入数组')], 'array'),
    array_filter: E('builtin', '按回调过滤数组元素。', [P('array', '输入数组'), P('callback', '判断函数')], 'array'),
    json_encode: E('builtin', '把 PHP 值编码为 JSON 字符串。', [P('value', '要编码的值')], 'string'),
    json_decode: E('builtin', '把 JSON 字符串解析为 PHP 值。', [P('json', 'JSON 字符串'), P('assoc', '是否转为关联数组')], 'mixed'),
    isset: E('builtin', '判断变量是否已设置且不为 null。', [P('var', '变量')], 'bool'),
    empty: E('builtin', '判断变量是否为空（""、0、"0"、null、[] 都算空）。', [P('var', '变量')], 'bool'),
    substr: E('builtin', '截取字符串片段。', [P('string', '字符串'), P('start', '起始位置'), P('length', '长度')], 'string'),
    str_replace: E('builtin', '替换字符串中所有匹配内容。', [P('search', '被替换内容'), P('replace', '替换内容'), P('subject', '目标字符串')], 'string'),
    trim: E('builtin', '去掉字符串首尾空白。', [P('string', '字符串')], 'string'),
    'PDO::prepare': E('library', '预处理 SQL 语句，防止 SQL 注入。', [P('sql', 'SQL 模板')], 'PDOStatement'),
    'PDO::execute': E('library', '执行预处理语句。', [P('params', '绑定参数')], 'bool'),
  };

  const ruby = {
    puts: E('builtin', '输出内容并换行。', [P('objects', '要输出的对象')], 'nil'),
    print: E('builtin', '输出内容但不换行。', [P('objects', '要输出的对象')], 'nil'),
    p: E('builtin', '以可读形式输出对象（调试用），返回对象本身。', [P('objects', '要输出的对象')], '对象'),
    gets: E('builtin', '从标准输入读取一行。', [], 'string'),
    length: E('builtin', '返回字符串/数组长度。', [], 'integer'),
    size: E('builtin', '返回集合元素个数。', [], 'integer'),
    push: E('builtin', '向数组末尾追加元素。', [P('item', '元素')], 'array'),
    pop: E('builtin', '移除并返回最后一个元素。', [], '元素'),
    each: E('builtin', '遍历集合并对每个元素执行代码块。', [P('block', '代码块')], '集合'),
    map: E('builtin', '对每个元素映射为新值，返回新数组。', [P('block', '代码块')], 'array'),
    select: E('builtin', '按条件筛选元素，返回新数组。', [P('block', '判断代码块')], 'array'),
    reduce: E('builtin', '把集合归约为单个值。', [P('initial', '初始值'), P('block', '累加代码块')], '对象'),
    split: E('builtin', '按分隔符切分字符串。', [P('pattern', '分隔符或正则')], 'array'),
    join: E('builtin', '把数组元素拼接为字符串。', [P('separator', '分隔符')], 'string'),
    to_s: E('builtin', '把对象转换为字符串。', [], 'string'),
    to_i: E('builtin', '把字符串转换为整数。', [], 'integer'),
    'File.read': E('library', '读取整个文件内容。', [P('path', '文件路径')], 'string'),
    'JSON.parse': E('library', '把 JSON 字符串解析为 Ruby 对象。', [P('source', 'JSON 字符串')], '对象'),
  };

  const swift = {
    print: E('builtin', '输出内容到控制台。', [P('items', '要输出的内容'), P('terminator', '结尾字符，默认换行')], 'Void'),
    'String.count': E('builtin', '返回字符串的字符数量。', [], 'Int'),
    'Array.append': E('builtin', '向数组末尾添加元素。', [P('element', '元素')], 'Void'),
    'Array.count': E('builtin', '返回数组元素个数。', [], 'Int'),
    'Array.sorted': E('builtin', '返回排序后的新数组。', [P('by', '比较闭包')], '[Element]'),
    'Array.map': E('builtin', '对数组每个元素做转换，返回新数组。', [P('transform', '转换闭包')], '[T]'),
    'Array.filter': E('builtin', '按条件过滤数组。', [P('isIncluded', '判断闭包')], '[Element]'),
    'String.split': E('builtin', '按分隔符切分字符串。', [P('separator', '分隔符')], '[Substring]'),
    'String.replacingOccurrences': E('builtin', '替换字符串中的内容。', [P('of', '被替换内容'), P('with', '新内容')], 'String'),
    'Int.init': E('builtin', '把字符串转换为整数，失败返回 nil。', [P('text', '数字字符串')], 'Int?'),
    'JSONDecoder.decode': E('library', '把 JSON 数据解码为指定类型。', [P('type', '目标类型'), P('from', 'JSON 数据')], 'T'),
  };

  const kotlin = {
    println: E('builtin', '输出一行内容到控制台。', [P('message', '要输出的内容')], 'Unit'),
    print: E('builtin', '输出内容但不换行。', [P('message', '要输出的内容')], 'Unit'),
    listOf: E('builtin', '创建只读列表。', [P('elements', '列表元素')], 'List<T>'),
    mutableListOf: E('builtin', '创建可变列表。', [P('elements', '初始元素')], 'MutableList<T>'),
    mapOf: E('builtin', '创建只读映射。', [P('pairs', '键值对')], 'Map<K, V>'),
    mutableMapOf: E('builtin', '创建可变映射。', [P('pairs', '键值对')], 'MutableMap<K, V>'),
    add: E('builtin', '向可变集合添加元素。', [P('element', '元素')], 'Boolean'),
    'String.length': E('builtin', '返回字符串长度。', [], 'Int'),
    'String.split': E('builtin', '按分隔符切分字符串。', [P('delimiters', '分隔符')], 'List<String>'),
    'String.toInt': E('builtin', '把字符串转换为 Int，失败返回 null。', [], 'Int?'),
    'List.sorted': E('builtin', '返回排序后的新列表。', [], 'List<T>'),
    'List.filter': E('builtin', '按条件过滤列表。', [P('predicate', '判断函数')], 'List<T>'),
    'List.map': E('builtin', '对每个元素做映射。', [P('transform', '映射函数')], 'List<R>'),
    readLine: E('builtin', '从标准输入读取一行。', [], 'String?'),
  };

  const sql = {
    SELECT: E('builtin', '查询数据：指定要返回的列。', [P('columns', '列名或 *'), P('FROM', '数据表')], '结果集'),
    WHERE: E('builtin', '过滤条件：只保留满足条件的行。', [P('condition', '布尔表达式')], '结果集'),
    JOIN: E('builtin', '把两个表的行按关联条件组合起来。', [P('table', '另一张表'), P('ON', '关联条件')], '结果集'),
    GROUP: E('builtin', 'GROUP BY：把行按列分组，常配合聚合函数。', [P('columns', '分组列')], '分组结果'),
    ORDER: E('builtin', 'ORDER BY：按列排序，可 ASC/DESC。', [P('columns', '排序列')], '结果集'),
    COUNT: E('builtin', '统计行数或非空值数量。', [P('expr', '列名或 *')], '整数'),
    SUM: E('builtin', '对数值列求和。', [P('expr', '数值列')], '数值'),
    AVG: E('builtin', '对数值列求平均值。', [P('expr', '数值列')], '数值'),
    INSERT: E('builtin', '向表中插入新行。', [P('INTO', '目标表'), P('VALUES', '各列的值')], '影响行数'),
    UPDATE: E('builtin', '修改表中满足条件的行。', [P('table', '目标表'), P('SET', '要更新的列'), P('WHERE', '条件')], '影响行数'),
    DELETE: E('builtin', '删除表中满足条件的行。', [P('FROM', '目标表'), P('WHERE', '条件')], '影响行数'),
  };

  const shell = {
    echo: E('builtin', '输出文本到终端。', [P('text', '要输出的内容')], 'void'),
    cd: E('builtin', '切换当前目录。', [P('path', '目标目录')], 'void'),
    ls: E('builtin', '列出目录内容。', [P('path', '目录，默认当前目录')], '文件列表'),
    grep: E('builtin', '在文本中按正则搜索匹配行。', [P('pattern', '正则'), P('files', '目标文件')], '匹配行'),
    sed: E('builtin', '流式编辑文本（替换/删除/打印）。', [P('script', '编辑命令'), P('file', '目标文件')], '处理后的文本'),
    awk: E('builtin', '按列处理文本并做统计/格式化。', [P('program', 'awk 程序'), P('file', '目标文件')], '处理结果'),
    cat: E('builtin', '输出文件内容到终端。', [P('file', '文件路径')], '文件内容'),
    curl: E('builtin', '发起 HTTP 请求。', [P('url', '请求地址'), P('options', '请求选项')], '响应内容'),
    export: E('builtin', '设置环境变量，子进程可见。', [P('NAME=value', '变量赋值')], 'void'),
    test: E('builtin', '判断条件是否成立，常用于 if。', [P('expression', '条件表达式')], '退出码'),
  };

  const r = {
    print: E('builtin', '输出内容到控制台。', [P('x', '要输出的对象')], 'NULL'),
    c: E('builtin', '把多个值组合成向量。', [P('values', '要组合的值')], 'vector'),
    length: E('builtin', '返回向量/列表的元素个数。', [P('x', '对象')], 'integer'),
    sum: E('builtin', '对向量元素求和。', [P('x', '数值向量')], 'number'),
    mean: E('builtin', '计算平均值。', [P('x', '数值向量')], 'number'),
    seq: E('builtin', '生成等差数列。', [P('from', '起点'), P('to', '终点'), P('by', '步长')], 'vector'),
    library: E('builtin', '加载 R 包。', [P('package', '包名')], 'void'),
    'data.frame': E('builtin', '创建数据框（表格）。', [P('columns', '各列数据')], 'data.frame'),
    'read.csv': E('builtin', '读取 CSV 文件为数据框。', [P('file', '文件路径')], 'data.frame'),
    ggplot: E('library', 'ggplot2：创建图形对象。', [P('data', '数据框'), P('mapping', 'aes 映射')], 'ggplot'),
    filter: E('library', 'dplyr：按条件筛选行。', [P('data', '数据框'), P('condition', '条件')], 'data.frame'),
    select: E('library', 'dplyr：选择列。', [P('data', '数据框'), P('columns', '列名')], 'data.frame'),
  };

  const generic = {
    log: E('builtin', '输出日志/调试信息。', [P('message', '要输出的内容')], 'void'),
    print: E('builtin', '输出内容到控制台。', [P('value', '要输出的值')], 'void'),
    len: E('builtin', '返回对象的长度/元素个数。', [P('value', '目标对象')], '整数'),
    map: E('builtin', '对集合元素做映射转换。', [P('callback', '映射函数')], '新集合'),
    filter: E('builtin', '按条件筛选集合元素。', [P('callback', '判断函数')], '新集合'),
    sort: E('builtin', '对集合排序。', [P('compare', '比较规则')], '排序结果'),
  };

  const ALIASES = { typescript: 'javascript', jsx: 'javascript', tsx: 'javascript' };
  const TABLE = { python, javascript: js, java, c, cpp, csharp, go, rust, php, ruby, swift, kotlin, sql, shell, r };

  function getBuiltin(langId, rawName) {
    const name = String(rawName || '').replace(/\s+/g, '').replace(/^\?\./, '');
    if (!name) return null;
    const lang = ALIASES[langId] || langId;
    const table = TABLE[lang] || {};
    const candidates = [name];
    const parts = name.split('.');
    if (parts.length > 1) {
      candidates.push(parts[parts.length - 1]);
      candidates.push(parts.slice(-2).join('.'));
    }
    for (const candidate of candidates) {
      if (table[candidate]) return { ...table[candidate], name: candidate, matched: candidate };
    }
    if (generic[name]) return { ...generic[name], name, matched: name };
    return null;
  }

  function listBuiltins(langId) {
    const lang = ALIASES[langId] || langId;
    return TABLE[lang] || {};
  }

  window.CodeLensBuiltins = { getBuiltin, listBuiltins };
})();
