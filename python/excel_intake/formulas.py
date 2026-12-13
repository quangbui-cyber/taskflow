import re
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP


UNSAFE_PATTERN = re.compile(r"(?:\[|\]|!|\b(?:NOW|TODAY|RAND|RANDBETWEEN|OFFSET|INDIRECT|WEBSERVICE|HYPERLINK)\s*\()", re.I)
TOKEN_PATTERN = re.compile(
    r"\s*(?:(\d+(?:\.\d+)?)|([A-Z]{1,3}\d+)|([A-Z_][A-Z0-9_]*)|(<=|>=|<>|=|<|>|\+|-|\*|/|\(|\)|,|:))",
    re.I,
)


def canonical_decimal(value):
    decimal = value if isinstance(value, Decimal) else Decimal(str(value))
    if decimal == decimal.to_integral_value():
        return str(decimal.quantize(Decimal("1")))
    return format(decimal.normalize(), "f")


class FormulaError(ValueError):
    pass


class FormulaParser:
    def __init__(self, expression, resolver, stack):
        if UNSAFE_PATTERN.search(expression):
            raise FormulaError("unsafe formula")
        self.tokens = self._tokenize(expression.lstrip("="))
        self.position = 0
        self.resolver = resolver
        self.stack = stack

    @staticmethod
    def _tokenize(expression):
        tokens = []
        position = 0
        while position < len(expression):
            match = TOKEN_PATTERN.match(expression, position)
            if not match:
                raise FormulaError("unsupported formula token")
            number, cell, name, operator = match.groups()
            tokens.append(number or cell.upper() if cell else name.upper() if name else operator)
            position = match.end()
        return tokens

    def peek(self):
        return self.tokens[self.position] if self.position < len(self.tokens) else None

    def take(self, expected=None):
        token = self.peek()
        if token is None or expected is not None and token != expected:
            raise FormulaError("unexpected formula token")
        self.position += 1
        return token

    def parse(self):
        value = self.comparison()
        if self.peek() is not None:
            raise FormulaError("trailing formula token")
        return value

    def comparison(self):
        left = self.additive()
        operator = self.peek()
        if operator in ("=", "<>", "<", "<=", ">", ">="):
            self.take()
            right = self.additive()
            return {
                "=": left == right,
                "<>": left != right,
                "<": left < right,
                "<=": left <= right,
                ">": left > right,
                ">=": left >= right,
            }[operator]
        return left

    def additive(self):
        value = self.multiplicative()
        while self.peek() in ("+", "-"):
            operator = self.take()
            operand = self.multiplicative()
            value = self.decimal(value) + self.decimal(operand) if operator == "+" else self.decimal(value) - self.decimal(operand)
        return value

    def multiplicative(self):
        value = self.unary()
        while self.peek() in ("*", "/"):
            operator = self.take()
            operand = self.decimal(self.unary())
            value = self.decimal(value) * operand if operator == "*" else self.decimal(value) / operand
        return value

    def unary(self):
        if self.peek() == "-":
            self.take()
            return -self.decimal(self.unary())
        return self.primary()

    def primary(self):
        token = self.take()
        if token == "(":
            value = self.comparison()
            self.take(")")
            return value
        if re.fullmatch(r"\d+(?:\.\d+)?", token):
            return Decimal(token)
        if re.fullmatch(r"[A-Z]{1,3}\d+", token):
            if self.peek() == ":":
                self.take(":")
                end = self.take()
                if not re.fullmatch(r"[A-Z]{1,3}\d+", end):
                    raise FormulaError("invalid range")
                return self.resolver((token, end), self.stack)
            return self.resolver(token, self.stack)
        if re.fullmatch(r"[A-Z_][A-Z0-9_]*", token) and self.peek() == "(":
            return self.function(token)
        raise FormulaError("names are not supported")

    def function(self, name):
        if name not in ("SUM", "MIN", "MAX", "ROUND", "IF"):
            raise FormulaError("function is not allowlisted")
        self.take("(")
        arguments = []
        if self.peek() != ")":
            while True:
                arguments.append(self.comparison())
                if self.peek() != ",":
                    break
                self.take(",")
        self.take(")")
        flat = []
        for argument in arguments:
            flat.extend(argument if isinstance(argument, list) else [argument])
        if name == "SUM":
            return sum((self.decimal(value) for value in flat), Decimal(0))
        if name == "MIN":
            return min(self.decimal(value) for value in flat)
        if name == "MAX":
            return max(self.decimal(value) for value in flat)
        if name == "ROUND" and len(arguments) == 2:
            places = int(self.decimal(arguments[1]))
            return self.decimal(arguments[0]).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
        if name == "IF" and len(arguments) == 3:
            return arguments[1] if bool(arguments[0]) else arguments[2]
        raise FormulaError("invalid function arguments")

    @staticmethod
    def decimal(value):
        if isinstance(value, bool) or isinstance(value, list):
            raise FormulaError("numeric value required")
        try:
            return value if isinstance(value, Decimal) else Decimal(str(value))
        except (InvalidOperation, ValueError) as error:
            raise FormulaError("numeric value required") from error


def evaluate_formula(expression, resolver, stack=None):
    return FormulaParser(expression, resolver, stack or set()).parse()
